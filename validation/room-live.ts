/**
 * ルームチェックの実測: 会場で鳴っている話し声から、残響時間と SNR（全体・帯域ごと）をどれだけ当てられるか。
 *
 *   node validation/room-live.ts            # 決めた窓で、調整用・確認用の両方を測って md を書く
 *   node validation/room-live.ts --sweep    # 調整用の話者だけで窓の長さを振る（md は書かない）
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`（fixtures/vctk/）。
 * 同じ話者の文を間 0.3〜1.5 秒で2分ぶん並べ、合成の残響（指数減衰のノイズ）を畳み込む。
 *
 * 会場が音質チェックの検証（会議室、RT60 0.2〜1.0秒）と違う点を条件にする:
 *  - 残響時間 0.6〜2.0秒（講義室〜ホール）
 *  - 客席の位置。直接音と残響音が同じ大きさの席（DRR 0dB）と、残響音が 6dB 大きい
 *    後ろの席（DRR −6dB）
 *  - 暗騒音。ピンクノイズを声の有効レベルの 25dB 下・15dB 下に敷く
 *
 * **前半6話者で窓の長さを決め、後半6話者は決めた後に一度だけ測る。**
 * 製品と同じ `RoomMeter` に 100ms ずつ流し、窓が埋まった後の解析をすべて数える。
 *
 * 出力: validation/room-live.md （git管理下）
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { decodeWav } from './lib/wav.ts';
import { fftConvolve } from './lib/dsp.ts';
import { makeRng } from './lib/rng.ts';
import { ROOT, parseArgs } from './lib/paths.ts';
import { ROOM_WINDOW_SEC, RoomMeter } from '../src/features/room/room.ts';
import { BAND_SNR_CALL_DB, BAND_SNR_MAX_DB } from '../src/features/room/band-snr.ts';
import { BiquadCascade, bandpassRbj, type Biquad } from '../src/lib/dsp/biquad.ts';
import { separateActiveFrames, snrFrameSize } from '../src/lib/speech/estimators.ts';
import { formatOctaveBand } from '../src/lib/dsp/octave.ts';

const DIR = resolve(ROOT, 'fixtures', 'vctk');
const OUT = resolve(ROOT, 'validation', 'room-live.md');
const SR = 16000;
const CHUNK = SR / 10;
const DURATION_SEC = 120;

const TUNE = ['p234', 'p237', 'p245', 'p248', 'p263', 'p272'];
const HOLDOUT = ['p241', 'p251', 'p260', 'p281', 'p299', 'p305'];
const RT60S = [0.6, 1.0, 1.4, 2.0];
const DRRS = [0, -6];

// --------------------------------------------------------------------------
// 素材
// --------------------------------------------------------------------------

function load(path: string): Float32Array {
  const b = readFileSync(path);
  const w = decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  if (w.sampleRate !== SR) throw new Error(`${path}: ${w.sampleRate}Hz`);
  return w.samples;
}

function trim(x: Float32Array): Float32Array {
  const win = 320;
  const lv: number[] = [];
  let peak = 0;
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += x[j] * x[j];
    const r = Math.sqrt(s / win);
    lv.push(r);
    if (r > peak) peak = r;
  }
  let a = 0;
  let b = lv.length - 1;
  while (a < b && lv[a] < peak * 0.03) a++;
  while (b > a && lv[b] < peak * 0.03) b--;
  return x.slice(a * win, (b + 1) * win);
}

function lecture(spk: string, seed: number): Float32Array {
  const files = readdirSync(DIR).filter((f) => f.startsWith(`vctk-files-${spk}-`)).sort();
  if (files.length === 0) throw new Error(`素材がありません: ${spk}`);
  const rng = makeRng(seed);
  const parts: Float32Array[] = [];
  let n = 0;
  let k = 0;
  while (n < DURATION_SEC * SR) {
    const u = trim(load(resolve(DIR, files[k++ % files.length])));
    parts.push(u);
    n += u.length;
    const gap = new Float32Array(Math.round((0.3 + rng() * 1.2) * SR));
    parts.push(gap);
    n += gap.length;
  }
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.subarray(0, DURATION_SEC * SR);
}

function gaussian(rng: () => number): number {
  const u = rng() || 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** RT60 秒の指数減衰ノイズの残響。DRR は直接音エネルギー ÷ 残響エネルギー[dB] */
function reverberate(x: Float32Array, rt60: number, drrDb: number, seed: number): Float32Array {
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

function pink(n: number, seed: number): Float32Array {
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

/** 有効音声レベル（50ms フレームのうち p95 から 25dB 以内の平均パワー）[線形パワー] */
function activePower(x: Float32Array): number {
  const fr = 800;
  const p: number[] = [];
  for (let i = 0; i + fr <= x.length; i += fr) {
    let s = 0;
    for (let j = i; j < i + fr; j++) s += x[j] * x[j];
    p.push(s / fr);
  }
  const db = p.map((v) => 10 * Math.log10(v + 1e-20));
  const sorted = [...db].sort((a, b) => a - b);
  const th = sorted[Math.floor(sorted.length * 0.95)] - 25;
  const act = p.filter((_, i) => db[i] >= th);
  return act.reduce((a, b) => a + b, 0) / act.length;
}

function withNoise(x: Float32Array, snrDb: number | null, seed: number): Float32Array {
  if (snrDb === null) {
    // 「暗騒音なし」でも、デジタルの無音にはしない（声の 60dB 下）
    snrDb = 60;
  }
  const n = pink(x.length, seed);
  let pn = 0;
  for (const v of n) pn += v * v;
  pn /= n.length;
  const g = Math.sqrt(activePower(x) / pn / Math.pow(10, snrDb / 10));
  return x.map((v, i) => v + n[i] * g);
}

// --------------------------------------------------------------------------
// 測定
// --------------------------------------------------------------------------

interface Readings { rt: (number | null)[]; confident: boolean[]; snr: (number | null)[]; }

function readAll(x: Float32Array, windows: number[]): Map<number, Readings> {
  const meters = windows.map((w) => ({ w, m: new RoomMeter(SR, { windowSec: w }), r: { rt: [], confident: [], snr: [] } as Readings }));
  for (let i = 0; i + CHUNK <= x.length; i += CHUNK) {
    const chunk = x.subarray(i, i + CHUNK);
    for (const o of meters) {
      if (o.m.push(chunk) && o.m.state.windowRemainingSec === 0) {
        o.r.rt.push(o.m.state.rt60Sec);
        o.r.confident.push(o.m.state.rt60Confident);
        o.r.snr.push(o.m.state.snrDb);
      }
    }
  }
  return new Map(meters.map((o) => [o.w, o.r]));
}

interface Cell { measured: number; confidentShare: number; maeConfident: number | null; maeAll: number | null; worstConfident: number | null; }

function summarize(rs: Readings[], truth: number): Cell {
  let n = 0, measured = 0, conf = 0;
  const errC: number[] = [];
  const errA: number[] = [];
  for (const r of rs) {
    for (let i = 0; i < r.rt.length; i++) {
      n++;
      const v = r.rt[i];
      if (v === null) continue;
      measured++;
      errA.push(Math.abs(v - truth));
      if (r.confident[i]) { conf++; errC.push(Math.abs(v - truth)); }
    }
  }
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    measured: measured / n, confidentShare: conf / n,
    maeConfident: mean(errC), maeAll: mean(errA),
    worstConfident: errC.length ? Math.max(...errC) : null,
  };
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const f = (v: number | null, d = 2) => (v === null ? '—' : v.toFixed(d));

function signalsFor(speakers: string[], rt: number, drr: number, snr: number | null): Float32Array[] {
  return speakers.map((s, i) => withNoise(reverberate(lecture(s, 100 + i), rt, drr, 50 + i), snr, 900 + i));
}

// --------------------------------------------------------------------------
// 帯域ごとの SNR
// --------------------------------------------------------------------------

/** RBJ のローパス・ハイパス（暗騒音の色付け用） */
function rbj(kind: 'lp' | 'hp', f0: number): Biquad {
  const w = (2 * Math.PI * f0) / SR;
  const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
  const c = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = kind === 'lp' ? (1 - c) / 2 : (1 + c) / 2;
  const b1 = kind === 'lp' ? 1 - c : -(1 + c);
  return { b0: b0 / a0, b1: b1 / a0, b2: b0 / a0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0 };
}

interface NoiseKind { label: string; color: (x: Float32Array) => Float32Array; snr: number; }

/**
 * 暗騒音の種類。全体の SNR は同じでも、帯域ごとの SNR が違う。
 * 空調・換気の低い唸りは低い帯域だけを覆い、全体の SNR は良く見える——帯域で言う理由。
 */
const NOISE_KINDS: NoiseKind[] = [
  { label: 'ピンクノイズ（全帯域）', color: (x) => x, snr: 20 },
  { label: '低い唸り（空調・換気、200Hz 以下）', color: (x) => new BiquadCascade([rbj('lp', 200), rbj('lp', 200), rbj('lp', 200)]).process(x), snr: 10 },
  { label: '高いシャー音（ファン・機器、2kHz 以上）', color: (x) => new BiquadCascade([rbj('hp', 2000), rbj('hp', 2000)]).process(x), snr: 15 },
];

/** 帯域ごとの真値: 声だけ・暗騒音だけを同じフィルタに通し、声は有音フレームで平均 */
function bandTruth(speech: Float32Array, noise: Float32Array, bands: number[]): number[] {
  const fs = snrFrameSize(SR);
  const frames: number[] = [];
  for (let i = 0; i + fs <= speech.length; i += fs) {
    let e = 0;
    for (let j = i; j < i + fs; j++) e += speech[j] * speech[j];
    frames.push(Math.sqrt(e / fs));
  }
  const active = separateActiveFrames(frames);
  return bands.map((c) => {
    const bp = bandpassRbj(c, Math.SQRT2, SR);
    const s = new BiquadCascade([bp, bp]).process(speech);
    const n = new BiquadCascade([bp, bp]).process(noise);
    let sA = 0, nA = 0, sN = 0;
    for (let k = 0; k < frames.length; k++) {
      if (!active[k]) continue;
      for (let j = k * fs; j < (k + 1) * fs; j++) sA += s[j] * s[j];
      nA += fs;
    }
    for (const v of n) sN += v * v;
    return 10 * Math.log10((sA / nA) / (sN / n.length));
  });
}

function bandReport(lines: string[], speakers: readonly string[]): void {
  lines.push('### 帯域ごとの SNR（RT60 1.0秒・DRR 0dB に色の付いた暗騒音を敷く）');
  lines.push('');
  lines.push('真値は、声だけ・暗騒音だけを同じ帯域フィルタに通した比（声は有音フレームで平均）。');
  lines.push(`表示は ${BAND_SNR_MAX_DB}dB で頭打ちにするので、誤差も真値を ${BAND_SNR_MAX_DB}dB で頭打ちにして比べた。`);
  lines.push(`「言えた」は真値が ${BAND_SNR_CALL_DB}dB 未満の帯域のうち、測定でも ${BAND_SNR_CALL_DB}dB 未満と出た割合。`);
  lines.push(`「空振り」は真値が ${BAND_SNR_CALL_DB + 3}dB 以上の帯域で、${BAND_SNR_CALL_DB}dB 未満と出た件数（境界のすぐ上は数えない）。`);
  lines.push('');
  lines.push('| 暗騒音 | 帯域 | 真値（中央値） | \\|測定−真値\\|（中央値 / 最大） | 言えた | 空振り |');
  lines.push('|---|---|---|---|---|---|');
  for (const kind of NOISE_KINDS) {
    const per = new Map<number, { truth: number[]; err: number[]; hit: number; should: number; fa: number; shouldNot: number }>();
    speakers.forEach((spk, i) => {
      const speech = reverberate(lecture(spk, 100 + i), 1.0, 0, 50 + i);
      const raw = kind.color(pink(speech.length, 900 + i));
      let pn = 0;
      for (const v of raw) pn += v * v;
      pn /= raw.length;
      const g = Math.sqrt(activePower(speech) / pn / Math.pow(10, kind.snr / 10));
      const noise = raw.map((v) => v * g);
      const mixed = speech.map((v, k) => v + noise[k]);
      const m = new RoomMeter(SR);
      const reads: (number | null)[][] = [];
      for (let k = 0; k + CHUNK <= mixed.length; k += CHUNK) {
        if (m.push(mixed.subarray(k, k + CHUNK)) && m.state.windowRemainingSec === 0) reads.push(m.state.bandSnrDb);
      }
      const bands = m.state.bands;
      const truth = bandTruth(speech, noise, bands);
      bands.forEach((c, b) => {
        if (!per.has(c)) per.set(c, { truth: [], err: [], hit: 0, should: 0, fa: 0, shouldNot: 0 });
        const o = per.get(c)!;
        o.truth.push(truth[b]);
        for (const r of reads) {
          const v = r[b];
          if (v === null) continue;
          // 表示は上限で頭打ちにするので、誤差も真値を上限で頭打ちにして比べる
          o.err.push(Math.abs(v - Math.min(truth[b], BAND_SNR_MAX_DB)));
          if (truth[b] < BAND_SNR_CALL_DB) { o.should++; if (v < BAND_SNR_CALL_DB) o.hit++; }
          else if (truth[b] >= BAND_SNR_CALL_DB + 3) { o.shouldNot++; if (v < BAND_SNR_CALL_DB) o.fa++; }
        }
      });
    });
    for (const [c, o] of per) {
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
      lines.push(`| ${kind.label} | ${formatOctaveBand(c)} | ${f(med(o.truth), 1)} dB | ${f(o.err.length ? med(o.err) : null, 1)} / ${f(o.err.length ? Math.max(...o.err) : null, 1)} dB | ${o.should ? `${o.hit}/${o.should}` : '—'} | ${o.shouldNot ? `${o.fa}/${o.shouldNot}` : '—'} |`);
    }
  }
  lines.push('');
}

function sweep(): void {
  const windows = [20, 30, 45, 60];
  console.log('調整用の話者で窓を振る（暗騒音なし）。各セル: 測れた割合 / 確定の割合 / 確定値のMAE[秒] / 確定値の最悪[秒]');
  for (const rt of RT60S) for (const drr of DRRS) {
    const per = signalsFor(TUNE, rt, drr, null).map((x) => readAll(x, windows));
    const cells = windows.map((w) => { const c = summarize(per.map((m) => m.get(w)!), rt); return `${w}s ${pct(c.measured)}/${pct(c.confidentShare)}/${f(c.maeConfident)}/${f(c.worstConfident)}`; });
    console.log(`RT${rt} DRR${drr} | ${cells.join(' | ')}`);
  }
}

function report(): void {
  const lines: string[] = [];
  lines.push('# 実測: ルームチェックが会場の話し声から残響時間と SNR をどれだけ当てるか');
  lines.push('');
  lines.push('`node validation/room-live.ts` の出力。**この文書は生成物である。**');
  lines.push('');
  lines.push(`声は実音声（VCTK、同じ話者の文を間 0.3〜1.5 秒で ${DURATION_SEC / 60} 分ぶん）。残響は合成（指数減衰のノイズ）。`);
  lines.push(`窓は \`ROOM_WINDOW_SEC = ${ROOM_WINDOW_SEC}\` 秒。窓が埋まった後、2秒ごとの解析をすべて数えた。`);
  lines.push('**調整用の6話者で窓の長さを決め、確認用の6話者は決めた後に一度だけ測った。**');
  lines.push('');
  lines.push('DRR は直接音と残響音のエネルギー比。0dB は直接音と残響音が同じ大きさの席、−6dB は残響音のほうが大きい後ろの席。');
  lines.push('');

  for (const [title, speakers] of [['調整用', TUNE], ['確認用（ホールドアウト）', HOLDOUT]] as const) {
    lines.push(`## ${title}: ${speakers.join(' / ')}`);
    lines.push('');
    lines.push('### 残響時間（暗騒音なし）');
    lines.push('');
    lines.push('| 真の RT60 | DRR | 値が出た割合 | 確定値の割合 | 確定値の平均誤差 | 確定値の最悪 | 参考値を含む平均誤差 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const rt of RT60S) for (const drr of DRRS) {
      const rs = signalsFor([...speakers], rt, drr, null).map((x) => readAll(x, [ROOM_WINDOW_SEC]).get(ROOM_WINDOW_SEC)!);
      const c = summarize(rs, rt);
      lines.push(`| ${rt.toFixed(1)} 秒 | ${drr} dB | ${pct(c.measured)} | ${pct(c.confidentShare)} | ${f(c.maeConfident)} 秒 | ${f(c.worstConfident)} 秒 | ${f(c.maeAll)} 秒 |`);
    }
    lines.push('');
    lines.push('### SNR（RT60 1.0秒・DRR 0dB に暗騒音を敷く）');
    lines.push('');
    lines.push('真値は「残響込みの声の有効レベル ÷ 暗騒音」。推定器は無音区間を暗騒音とみなすので、');
    lines.push('残響の長い部屋では間が残響で埋まり、低めに出る側に外れうる。');
    lines.push('');
    lines.push('| 真の SNR | 値が出た割合 | 推定の中央値 | 平均誤差 | 最悪 |');
    lines.push('|---|---|---|---|---|');
    for (const snr of [25, 15]) {
      const rs = signalsFor([...speakers], 1.0, 0, snr).map((x) => readAll(x, [ROOM_WINDOW_SEC]).get(ROOM_WINDOW_SEC)!);
      const vals = rs.flatMap((r) => r.snr).filter((v): v is number => v !== null);
      const all = rs.flatMap((r) => r.snr).length;
      const err = vals.map((v) => Math.abs(v - snr));
      const sorted = [...vals].sort((a, b) => a - b);
      lines.push(`| ${snr} dB | ${pct(vals.length / all)} | ${f(sorted[sorted.length >> 1] ?? null, 1)} dB | ${f(err.length ? err.reduce((a, b) => a + b, 0) / err.length : null, 1)} dB | ${f(err.length ? Math.max(...err) : null, 1)} dB |`);
    }
    lines.push('');
    bandReport(lines, speakers);
  }
  writeFileSync(OUT, lines.join('\n'));
  console.log(`書き出し: ${OUT}`);
}

const args = parseArgs(process.argv.slice(2));
if (!existsSync(DIR) || readdirSync(DIR).length === 0) {
  console.error(`素材がありません: ${DIR}`);
  console.error('npm run fetch-corpus -- --source=vctk-files --limit=90');
  process.exit(1);
}
if (args.sweep === true) sweep(); else report();
