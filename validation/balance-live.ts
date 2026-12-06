/**
 * バランスチェックの実測: 2か所の差（客席 − ステージ近く）で、加えた色付けを
 * どれだけ当て、何もしていないのにどれだけ「違う」と言うか。
 *
 *   node validation/balance-live.ts
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`（fixtures/vctk/）。
 *
 * 1人の話者の文を、前半をステージ近く（基準）、後半を客席に使う。**内容が違う**
 * ことが肝心で、同じ文を2回測れば内容の揺れが消えて楽観になる。
 *
 *  - ステージ近く: 残響 RT60 1.0秒、直接音が残響音より 6dB 大きい
 *  - 客席: 同じ部屋で残響音のほうが 3dB 大きい席。暗騒音（ピンクノイズ）を声の 25dB 下に敷く
 *  - 客席にだけ色付けを足す（鳴らし方の違いの代わり）: なし／低音 +6dB／2kHz −6dB／高音 −6dB
 *
 * 「真の形の差」は色付けフィルタの振幅応答をオクターブ内で平均し、測定と同じく
 * 全帯域の中央値を引いたもの。
 *
 * 前半6話者（調整用）で `CALL_DB` / `STANDARD_CALL_DB` の位置を確かめ、後半6話者は
 * 確認用。話者を入れ替えたとき（基準と客席で話者が違う）も測る。
 *
 * 出力: validation/balance-live.md （git管理下）
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { decodeWav } from './lib/wav.ts';
import { fftConvolve } from './lib/dsp.ts';
import { makeRng } from './lib/rng.ts';
import { ROOT } from './lib/paths.ts';
import { BiquadCascade, biquadMagnitude, type Biquad } from '../src/lib/dsp/biquad.ts';
import { OCTAVE_LOWER_RATIO, OCTAVE_UPPER_RATIO } from '../src/lib/dsp/octave.ts';
import {
  BalanceMeter, CALL_DB, CALLABLE_BANDS_HZ, CAPTURE_SPEECH_SEC, STANDARD_CALL_DB, shapeDiff,
} from '../src/features/balance/balance.ts';

const DIR = resolve(ROOT, 'fixtures', 'vctk');
const OUT = resolve(ROOT, 'validation', 'balance-live.md');
const SR = 16000;
const CHUNK = SR / 10;

const TUNE = ['p234', 'p237', 'p245', 'p248', 'p263', 'p272'];
const HOLDOUT = ['p241', 'p251', 'p260', 'p281', 'p299', 'p305'];

// --------------------------------------------------------------------------
// 素材
// --------------------------------------------------------------------------

function load(path: string): Float32Array {
  const b = readFileSync(path);
  const w = decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  if (w.sampleRate !== SR) throw new Error(`${path}: ${w.sampleRate}Hz`);
  return w.samples;
}

/** 話者の文を間を空けて並べる。half=0 は前半の文、1 は後半の文だけ使う */
function talk(spk: string, half: 0 | 1, seconds: number, seed: number): Float32Array {
  const all = readdirSync(DIR).filter((f) => f.startsWith(`vctk-files-${spk}-`)).sort();
  const files = half === 0 ? all.slice(0, all.length >> 1) : all.slice(all.length >> 1);
  const rng = makeRng(seed);
  const parts: Float32Array[] = [];
  let n = 0;
  let k = 0;
  while (n < seconds * SR) {
    const u = load(resolve(DIR, files[k++ % files.length]));
    parts.push(u);
    n += u.length;
    const gap = new Float32Array(Math.round((0.3 + rng() * 1.0) * SR));
    parts.push(gap);
    n += gap.length;
  }
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.subarray(0, seconds * SR);
}

function gaussian(rng: () => number): number {
  const u = rng() || 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

function room(x: Float32Array, rt60: number, drrDb: number, seed: number): Float32Array {
  const rng = makeRng(seed);
  const len = Math.round(rt60 * 1.2 * SR);
  const ir = new Float32Array(len);
  const decay = Math.log(1000) / (rt60 * SR);
  let e = 0;
  for (let i = 1; i < len; i++) { ir[i] = gaussian(rng) * Math.exp(-decay * i); e += ir[i] * ir[i]; }
  const g = Math.pow(10, -drrDb / 20) / Math.sqrt(e);
  for (let i = 1; i < len; i++) ir[i] *= g;
  ir[0] = 1;
  return fftConvolve(x, ir).subarray(0, x.length);
}

function pinkNoise(n: number, seed: number): Float32Array {
  const rng = makeRng(seed);
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = gaussian(rng);
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return out;
}

/** 声の有効パワー（p95 から 25dB 以内の 50ms フレームの平均） */
function activePower(x: Float32Array): number {
  const fr = 800;
  const p: number[] = [];
  for (let i = 0; i + fr <= x.length; i += fr) {
    let s = 0;
    for (let j = i; j < i + fr; j++) s += x[j] * x[j];
    p.push(s / fr);
  }
  const db = p.map((v) => 10 * Math.log10(v + 1e-20));
  const th = [...db].sort((a, b) => a - b)[Math.floor(db.length * 0.95)] - 25;
  const act = p.filter((_, i) => db[i] >= th);
  return act.reduce((a, b) => a + b, 0) / act.length;
}

function addNoise(x: Float32Array, snrDb: number, seed: number): Float32Array {
  const n = pinkNoise(x.length, seed);
  let pn = 0;
  for (const v of n) pn += v * v;
  pn /= n.length;
  const g = Math.sqrt(activePower(x) / pn / Math.pow(10, snrDb / 10));
  return x.map((v, i) => v + n[i] * g);
}

// ---- RBJ Audio EQ Cookbook ----

function peaking(f0: number, gainDb: number, q: number): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * f0) / SR;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0, b1: (-2 * Math.cos(w)) / a0, b2: (1 - alpha * A) / a0,
    a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha / A) / a0,
  };
}

function shelf(kind: 'low' | 'high', f0: number, gainDb: number): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * f0) / SR;
  const alpha = (Math.sin(w) / 2) * Math.SQRT2; // S = 1
  const c = Math.cos(w);
  const sA = 2 * Math.sqrt(A) * alpha;
  const sign = kind === 'low' ? 1 : -1;
  const b0 = A * ((A + 1) - sign * (A - 1) * c + sA);
  const b1 = sign * 2 * A * ((A - 1) - sign * (A + 1) * c);
  const b2 = A * ((A + 1) - sign * (A - 1) * c - sA);
  const a0 = (A + 1) + sign * (A - 1) * c + sA;
  const a1 = -sign * 2 * ((A - 1) + sign * (A + 1) * c);
  const a2 = (A + 1) + sign * (A - 1) * c - sA;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

interface Coloring { label: string; filters: Biquad[]; }

const COLORINGS: Coloring[] = [
  { label: '色付けなし', filters: [] },
  { label: '低音 +6dB（250Hz 以下の棚）', filters: [shelf('low', 250, 6)] },
  { label: '2kHz −6dB（山型、Q 1）', filters: [peaking(2000, -6, 1)] },
  { label: '高音 −6dB（4kHz 以上の棚）', filters: [shelf('high', 4000, -6)] },
  // オクターブで平均すると 6dB の色付けは 3〜5dB にしか見えない。強いものも並べる
  { label: '低音 +9dB（250Hz 以下の棚）', filters: [shelf('low', 250, 9)] },
  { label: '1kHz +9dB（山型、Q 1）', filters: [peaking(1000, 9, 1)] },
  { label: '2kHz −9dB（山型、Q 1）', filters: [peaking(2000, -9, 1)] },
  { label: '500Hz −9dB（山型、Q 1）', filters: [peaking(500, -9, 1)] },
];

/** 色付けのオクターブバンドごとの真の差[dB]（帯域内で対数周波数に等間隔に平均） */
function trueBandDb(filters: Biquad[], bands: number[]): number[] {
  return bands.map((c) => {
    let s = 0;
    const steps = 32;
    for (let i = 0; i < steps; i++) {
      const f = c * OCTAVE_LOWER_RATIO * Math.pow(OCTAVE_UPPER_RATIO / OCTAVE_LOWER_RATIO, (i + 0.5) / steps);
      let m = 1;
      for (const q of filters) m *= biquadMagnitude(q, f, SR);
      s += m * m;
    }
    return 10 * Math.log10(s / steps);
  });
}

function color(x: Float32Array, filters: Biquad[]): Float32Array {
  return filters.length ? new BiquadCascade(filters).process(x) : x;
}

// --------------------------------------------------------------------------
// 測定
// --------------------------------------------------------------------------

/** 基準と客席を製品の解析器に流し、客席 − 基準 の形の差と、各取り込みの標準との差を返す */
function measure(stage: Float32Array, seat: Float32Array) {
  const m = new BalanceMeter(SR);
  const feed = (x: Float32Array) => { for (let i = 0; i + CHUNK <= x.length; i += CHUNK) m.push(x.subarray(i, i + CHUNK)); };
  m.beginReference();
  feed(stage);
  const afterRef = m.state;
  if (afterRef.referenceDb === null) throw new Error('基準が取り切れない（素材が短い）');
  m.beginSeat();
  feed(seat);
  const s = m.state;
  if (s.seatVsReference === null) throw new Error('客席が取り切れない（素材が短い）');
  return { bands: s.bands, diff: s.seatVsReference, refVsStandard: afterRef.vsStandard!, seatDb: s.seatDb! };
}

interface Tally { n: number; falseCalls: number; nullBands: number; misses: number; hitBands: number; maxErr: number; errSum: number; }

const newTally = (): Tally => ({ n: 0, falseCalls: 0, nullBands: 0, misses: 0, hitBands: 0, maxErr: 0, errSum: 0 });

/** 判定に使うバンドだけを数える（125 帯・8k 帯は棒に出すだけ） */
function score(t: Tally, est: number[], truth: number[], call: number, bands: number[]): void {
  for (let i = 0; i < est.length; i++) {
    if (!CALLABLE_BANDS_HZ.includes(bands[i])) continue;
    const err = Math.abs(est[i] - truth[i]);
    t.n++;
    t.errSum += err;
    if (err > t.maxErr) t.maxErr = err;
    if (Math.abs(truth[i]) < 1.5) {
      t.nullBands++;
      if (Math.abs(est[i]) >= call) t.falseCalls++;
    } else if (Math.abs(truth[i]) >= 4.5) {
      t.hitBands++;
      if (Math.abs(est[i]) < call || Math.sign(est[i]) !== Math.sign(truth[i])) t.misses++;
    }
  }
}

const SPEECH = CAPTURE_SPEECH_SEC * 3; // 間を含めた実時間。声30秒が確実に取れる長さ

function run(speakers: string[]) {
  const rows: { label: string; t: Tally }[] = [];
  const perBandErr = new Map<number, number[]>();
  let bands: number[] = [];
  for (const c of COLORINGS) {
    const t = newTally();
    speakers.forEach((spk, i) => {
      const stage = room(talk(spk, 0, SPEECH, 10 + i), 1.0, 6, 100 + i);
      const seat = addNoise(room(color(talk(spk, 1, SPEECH, 20 + i), c.filters), 1.0, -3, 200 + i), 25, 300 + i);
      const r = measure(stage, seat);
      bands = r.bands;
      const truth = shapeDiff(trueBandDb(c.filters, r.bands), r.bands.map(() => 0));
      score(t, r.diff, truth, CALL_DB, r.bands);
      r.bands.forEach((b, k) => perBandErr.set(b, [...(perBandErr.get(b) ?? []), Math.abs(r.diff[k] - truth[k])]));
    });
    rows.push({ label: c.label, t });
  }
  // 話者を入れ替える（基準と客席で別の話者）。色付けなし
  const swap = newTally();
  speakers.forEach((spk, i) => {
    const other = speakers[(i + 1) % speakers.length];
    const stage = room(talk(spk, 0, SPEECH, 10 + i), 1.0, 6, 100 + i);
    const seat = addNoise(room(talk(other, 1, SPEECH, 20 + i), 1.0, -3, 200 + i), 25, 300 + i);
    const r = measure(stage, seat);
    score(swap, r.diff, r.bands.map(() => 0), CALL_DB, r.bands);
  });
  // 標準的な話し声との差（素の声に近いステージ近く）
  const std: number[][] = [];
  speakers.forEach((spk, i) => {
    const stage = room(talk(spk, 0, SPEECH, 10 + i), 1.0, 6, 100 + i);
    const seat = room(talk(spk, 1, SPEECH, 20 + i), 1.0, 6, 200 + i);
    std.push(measure(stage, seat).refVsStandard);
  });
  return { rows, swap, std, bands, perBandErr };
}

const pct = (a: number, b: number) => (b === 0 ? '—' : `${((a / b) * 100).toFixed(0)}%（${a}/${b}）`);

function report(): void {
  const L: string[] = [];
  L.push('# 実測: バランスチェックが2か所の差から色付けをどれだけ当てるか');
  L.push('');
  L.push('`node validation/balance-live.ts` の出力。**この文書は生成物である。**');
  L.push('');
  L.push(`声は実音声（VCTK）。1人の話者の前半の文で基準（ステージ近く）を、後半の文で客席を測る（**内容が違う**）。`);
  L.push(`取り込みは声 ${CAPTURE_SPEECH_SEC} 秒ずつ。残響は合成（RT60 1.0秒）で、ステージ近くは直接音が 6dB 大きく、`);
  L.push('客席は残響音が 3dB 大きい。客席には暗騒音（ピンクノイズ）を声の 25dB 下に敷き、色付けを加える。');
  L.push('');
  L.push(`「違う」と言う下限は \`CALL_DB = ${CALL_DB}\` dB。真の差が 1.5dB 未満の帯域で下限を超えたら空振り、`);
  L.push('真の差が 4.5dB 以上の帯域で下限に届かないか向きを間違えたら見落としと数える。');
  L.push(`空振り・見落としは判定に使うバンド（${CALLABLE_BANDS_HZ.map((b) => (b >= 1000 ? `${b / 1000}k` : `${b}`)).join(' / ')}）だけで数える。`);
  L.push('誤差の列と帯域ごとの表は 125 帯も含む（判定から外した理由が読めるように）。');
  L.push('');
  for (const [title, speakers] of [['調整用', TUNE], ['確認用（ホールドアウト）', HOLDOUT]] as const) {
    const r = run([...speakers]);
    L.push(`## ${title}: ${speakers.join(' / ')}`);
    L.push('');
    L.push(`バンド: ${r.bands.map((b) => (b >= 1000 ? `${b / 1000}k` : `${b}`)).join(' / ')} Hz（16kHz 素材なので 8k 帯は無い）`);
    L.push('');
    L.push('| 客席の色付け | 平均誤差 | 最悪の誤差 | 空振り | 見落とし |');
    L.push('|---|---|---|---|---|');
    for (const { label, t } of r.rows) {
      L.push(`| ${label} | ${(t.errSum / t.n).toFixed(2)} dB | ${t.maxErr.toFixed(2)} dB | ${pct(t.falseCalls, t.nullBands)} | ${pct(t.misses, t.hitBands)} |`);
    }
    L.push(`| **基準と客席で話者が違う**（色付けなし） | ${(r.swap.errSum / r.swap.n).toFixed(2)} dB | ${r.swap.maxErr.toFixed(2)} dB | ${pct(r.swap.falseCalls, r.swap.nullBands)} | — |`);
    L.push('');
    L.push('帯域ごとの誤差の最悪（同じ話者、全色付け）:');
    L.push('');
    L.push(`| ${r.bands.map((b) => (b >= 1000 ? `${b / 1000}k` : `${b}`)).join(' | ')} |`);
    L.push(`|${r.bands.map(() => '---').join('|')}|`);
    L.push(`| ${r.bands.map((b) => Math.max(...r.perBandErr.get(b)!).toFixed(1)).join(' | ')} |`);
    L.push('');
    L.push(`### 標準的な話し声の形との差（参考。\`STANDARD_CALL_DB = ${STANDARD_CALL_DB}\` dB）`);
    L.push('');
    L.push('ステージ近くの取り込みを Moore et al. (2008) の会話音声の平均スペクトルと比べたもの。');
    L.push('色付けは加えていないので、ここに出る差は**話者の声質と録音系**（VCTK はスタジオ収録）の違い。');
    L.push('');
    L.push(`| 話者 | ${r.bands.map((b) => (b >= 1000 ? `${b / 1000}k` : `${b}`)).join(' | ')} | 下限を超えた帯域（判定に使うバンドのみ） |`);
    L.push(`|---|${r.bands.map(() => '---').join('|')}|---|`);
    r.std.forEach((d, i) => {
      L.push(`| ${speakers[i]} | ${d.map((v) => v.toFixed(1)).join(' | ')} | ${d.filter((v, k) => CALLABLE_BANDS_HZ.includes(r.bands[k]) && Math.abs(v) >= STANDARD_CALL_DB).length} |`);
    });
    L.push('');
  }
  writeFileSync(OUT, L.join('\n'));
  console.log(`書き出し: ${OUT}`);
}

if (!existsSync(DIR) || readdirSync(DIR).length === 0) {
  console.error(`素材がありません: ${DIR}`);
  console.error('npm run fetch-corpus -- --source=vctk-files --limit=90');
  process.exit(1);
}
report();
