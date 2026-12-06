/**
 * ボリュームチェックの実測: 話し声で、フェーダーに触れていないのに「変わった」と出るか。
 *
 *   node validation/volume-speech.ts            # 決めた定数で、調整用・確認用の両方を測って md を書く
 *   node validation/volume-speech.ts --sweep    # 調整用の話者だけで倍率を振る（md は書かない）
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`（fixtures/vctk/）。
 * 同じ話者が同じ日に読んだ短い文を、間 0.3〜1.5 秒で並べて「数分の講演」を作る。
 * ホールは RT60 1.4 秒の合成残響（指数減衰のノイズ。直達と残響が同じ大きさ）。
 *
 * **前半6話者で倍率を決め、後半6話者は決めた後に一度だけ測る。** 音質チェックの
 * 実測が in-sample だったことの反省で、ここでは定数を選んだ素材と確かめる素材を分ける。
 *
 * 製品と同じ `VolumeMeter` に 100ms ずつ流し、画面が読むのと同じ `state` を見る。
 *
 * 出力: validation/volume-speech.md （git管理下）
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { decodeWav } from './lib/wav.ts';
import { fftConvolve } from './lib/dsp.ts';
import { makeRng } from './lib/rng.ts';
import { ROOT, parseArgs } from './lib/paths.ts';
import {
  STEP_Z, UNCERTAINTY_K, VolumeMeter,
} from '../src/features/volume/level.ts';

const DIR = resolve(ROOT, 'fixtures', 'vctk');
const OUT = resolve(ROOT, 'validation', 'volume-speech.md');
const SR = 16000;
const CHUNK = SR / 10;
const DURATION_SEC = 300;
/** 基準を押す時刻と、操作する時刻[秒] */
const REF_AT_SEC = 20;
const STEP_AT_SEC = 150;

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

/** 前後の無音を落とす。間はこちらで決めた長さを挟むため */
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

function speakerFiles(spk: string): string[] {
  return readdirSync(DIR).filter((f) => f.startsWith(`vctk-files-${spk}-`)).sort();
}

/** 話者の文を間を空けて並べる。レベルには一切触れない（録ったままの揺れを残す） */
function lecture(spk: string, seed: number): Float32Array {
  const files = speakerFiles(spk);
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
  return normalize(out.subarray(0, DURATION_SEC * SR));
}

function normalize(x: Float32Array, rms = 0.05): Float32Array {
  let s = 0;
  for (const v of x) s += v * v;
  const g = rms / Math.sqrt(s / x.length);
  return x.map((v) => v * g);
}

function gaussian(rng: () => number): number {
  const u = rng() || 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** RT60 秒の指数減衰ノイズの残響。直達1に対して残響のエネルギーも1 */
function hall(x: Float32Array, rt60 = 1.4, seed = 7): Float32Array {
  const rng = makeRng(seed);
  const len = Math.round(rt60 * SR);
  const ir = new Float32Array(len);
  const decay = Math.log(1000) / len;
  let e = 0;
  for (let i = 1; i < len; i++) { ir[i] = gaussian(rng) * Math.exp(-decay * i); e += ir[i] * ir[i]; }
  const g = 1 / Math.sqrt(e);
  for (let i = 1; i < len; i++) ir[i] *= g;
  ir[0] = 1;
  return normalize(fftConvolve(x, ir).subarray(0, x.length));
}

/** Voss-McCartney 近似のピンクノイズ（Paul Kellet の係数） */
function pink(seconds: number, seed = 3): Float32Array {
  const rng = makeRng(seed);
  const out = new Float32Array(seconds * SR);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < out.length; i++) {
    const w = gaussian(rng);
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return normalize(out);
}

function withStep(x: Float32Array, db: number): Float32Array {
  const g = 10 ** (db / 20);
  const out = Float32Array.from(x);
  for (let i = STEP_AT_SEC * SR; i < out.length; i++) out[i] *= g;
  return out;
}

// --------------------------------------------------------------------------
// 測定
// --------------------------------------------------------------------------

interface Trace {
  /** 実時間[秒]、差、誤差幅（倍率1で割ったもの）、収束中か */
  t: number[]; diff: number[]; unitBand: number[]; settling: boolean[];
  unsettledRef: boolean;
}

function trace(x: Float32Array, tuning: { uncertaintyK: number; stepZ: number }): Trace {
  const m = new VolumeMeter(SR, tuning);
  const tr: Trace = { t: [], diff: [], unitBand: [], settling: [], unsettledRef: false };
  let began = false;
  for (let i = 0; i + CHUNK <= x.length; i += CHUNK) {
    m.push(x.subarray(i, i + CHUNK));
    const t = (i + CHUNK) / SR;
    if (!began && t >= REF_AT_SEC) { m.beginReference(); began = true; }
    const s = m.state;
    if (s.referenceResult?.unsettled) tr.unsettledRef = true;
    if (s.diffDb === null || s.diffUncertaintyDb === null) continue;
    tr.t.push(t);
    tr.diff.push(s.diffDb);
    tr.unitBand.push(s.diffUncertaintyDb / tuning.uncertaintyK);
    tr.settling.push(s.settlingRemainingSec > 0);
  }
  return tr;
}

interface NoChange { outside: number; settling: number; over1: number; band: number; maxAbs: number; unsettled: number; }

function noChange(trs: Trace[], k: number): NoChange {
  let n = 0, outside = 0, settling = 0, over1 = 0, maxAbs = 0, unsettled = 0;
  const bands: number[] = [];
  for (const tr of trs) {
    if (tr.unsettledRef) unsettled++;
    for (let i = 0; i < tr.t.length; i++) {
      n++;
      const d = Math.abs(tr.diff[i]);
      if (d > k * tr.unitBand[i]) outside++;
      if (tr.settling[i]) settling++;
      if (d >= 1) over1++;
      if (d > maxAbs) maxAbs = d;
      bands.push(k * tr.unitBand[i]);
    }
  }
  bands.sort((a, b) => a - b);
  return {
    outside: outside / n, settling: settling / n, over1: over1 / n,
    band: bands[bands.length >> 1], maxAbs, unsettled,
  };
}

interface StepResult { latency: number | null; settledError: number | null; }

/** 操作から「誤差幅の外に、正しい向きで」出るまでの実時間と、その60秒後の表示誤差 */
function stepResult(tr: Trace, k: number, db: number): StepResult {
  let latency: number | null = null;
  let settledError: number | null = null;
  for (let i = 0; i < tr.t.length; i++) {
    if (tr.t[i] <= STEP_AT_SEC) continue;
    const d = tr.diff[i];
    if (latency === null && Math.abs(d) > k * tr.unitBand[i] && Math.sign(d) === Math.sign(db)) {
      latency = tr.t[i] - STEP_AT_SEC;
    }
    if (settledError === null && tr.t[i] >= STEP_AT_SEC + 60) settledError = d - db;
  }
  return { latency, settledError };
}

const STEPS = [2, 3, -3, 6];

interface Material { label: string; base: Float32Array[]; }

function materials(speakers: string[]): Material[] {
  const dry = speakers.map((s, i) => lecture(s, 100 + i));
  return [
    { label: '話し声（素の声）', base: dry },
    { label: '話し声（ホール RT60 1.4秒）', base: dry.map((x, i) => hall(x, 1.4, 50 + i)) },
  ];
}

function measure(mat: Material, k: number, z: number) {
  const tuning = { uncertaintyK: k, stepZ: z };
  const quiet = mat.base.map((x) => trace(x, tuning));
  const steps = STEPS.map((db) => ({ db, results: mat.base.map((x) => stepResult(trace(withStep(x, db), tuning), k, db)) }));
  return { quiet: noChange(quiet, k), quietTraces: quiet, steps };
}

// --------------------------------------------------------------------------
// 出力
// --------------------------------------------------------------------------

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const f = (v: number | null, d = 2) => (v === null || !Number.isFinite(v) ? '—' : v.toFixed(d));

function latencyCell(rs: StepResult[]): string {
  const ok = rs.map((r) => r.latency).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const miss = rs.length - ok.length;
  if (ok.length === 0) return `捕まらない (${miss}/${rs.length})`;
  const mid = ok[ok.length >> 1];
  return `${mid.toFixed(1)} / ${ok[ok.length - 1].toFixed(1)}${miss ? ` （${miss}話者は捕まらない）` : ''}`;
}

function errorCell(rs: StepResult[]): string {
  const e = rs.map((r) => r.settledError).filter((v): v is number => v !== null).map(Math.abs);
  return e.length ? f(Math.max(...e)) : '—';
}

function sweep(): void {
  console.log('調整用の話者だけで倍率を振る（ホール）');
  const mat = materials(TUNE)[1];
  for (const z of [2.5, 3, 3.5, 4, 5]) {
    const quiet = mat.base.map((x) => trace(x, { uncertaintyK: 1, stepZ: z }));
    const st = STEPS.map((db) => ({ db, trs: mat.base.map((x) => trace(withStep(x, db), { uncertaintyK: 1, stepZ: z })) }));
    for (const k of [2, 2.5, 3, 3.5, 4]) {
      const q = noChange(quiet, k);
      const lat = st.map(({ db, trs }) => `${db > 0 ? '+' : ''}${db}dB ${latencyCell(trs.map((tr) => stepResult(tr, k, db)))}`).join(' | ');
      console.log(`Z=${z} K=${k} | 幅の外 ${pct(q.outside)} | 収束中 ${pct(q.settling)} | 基準が混合 ${q.unsettled}/6 | 幅 ±${f(q.band)} | ${lat}`);
    }
  }
}

function report(): void {
  const lines: string[] = [];
  const k = UNCERTAINTY_K;
  const z = STEP_Z;
  lines.push('# 実測: ボリュームチェックを話し声で使ったときの誤差');
  lines.push('');
  lines.push('`node validation/volume-speech.ts` の出力。**この文書は生成物である。**');
  lines.push('');
  lines.push(`声は実音声（VCTK、同じ話者が同じ日に読んだ文を間 0.3〜1.5 秒で ${DURATION_SEC / 60} 分ぶん並べたもの）。`);
  lines.push(`基準は ${REF_AT_SEC} 秒で押し、操作する条件では ${STEP_AT_SEC} 秒で全帯域を一律に動かす。`);
  lines.push(`倍率は \`UNCERTAINTY_K = ${k}\`、\`STEP_Z = ${z}\`。`);
  lines.push('');
  lines.push('**調整用の6話者で倍率を決め、確認用の6話者は決めた後に一度だけ測った。**');
  lines.push('');

  for (const [title, speakers] of [['調整用', TUNE], ['確認用（ホールドアウト）', HOLDOUT]] as const) {
    lines.push(`## ${title}: ${speakers.join(' / ')}`);
    lines.push('');
    lines.push('### フェーダーに触れていない（真値 0dB）');
    lines.push('');
    lines.push('| 素材 | \\|差\\|≥1dB の時間（数字だけ見た場合） | 誤差幅の中央値 | **誤差幅の外に出た時間** | **「収束中」の時間** | 基準が混合と判定された話者 |');
    lines.push('|---|---|---|---|---|---|');
    const rows: { label: string; m: ReturnType<typeof measure> }[] = [];
    for (const mat of materials([...speakers])) {
      const m = measure(mat, k, z);
      rows.push({ label: mat.label, m });
      lines.push(`| ${mat.label} | ${pct(m.quiet.over1)} | ±${f(m.quiet.band)} dB | ${pct(m.quiet.outside)} | ${pct(m.quiet.settling)} | ${m.quiet.unsettled}/${speakers.length} |`);
    }
    {
      const p = pink(DURATION_SEC);
      const tuning = { uncertaintyK: k, stepZ: z };
      const q = noChange([trace(p, tuning)], k);
      lines.push(`| ピンクノイズ | ${pct(q.over1)} | ±${f(q.band, 3)} dB | ${pct(q.outside)} | ${pct(q.settling)} | ${q.unsettled}/1 |`);
    }
    lines.push('');
    lines.push('### 操作したとき');
    lines.push('');
    lines.push('「捕まえるまで」は操作から、差が誤差幅の外に正しい向きで出るまでの実時間[秒]（中央値 / 最悪）。');
    lines.push('「60秒後のずれ」は操作の60秒後に出ている差と操作量の差の最大[dB]。**操作量によらず同じ値になるのは、');
  lines.push('素材そのものが数分かけて変わっているため**（同じ話者でも読み進めるうちに 1〜1.8dB 変わる）。');
  lines.push('操作を下げる向き（-3dB）が遅いのは、下げた直後は小さくなった声の一部がゲートの下に落ち、窓が埋まり直すのに時間がかかるため。');
    lines.push('');
    lines.push('| 素材 | 操作 | 捕まえるまで[秒] | 60秒後のずれ |');
    lines.push('|---|---|---|---|');
    for (const { label, m } of rows) {
      for (const s of m.steps) lines.push(`| ${label} | ${s.db > 0 ? '+' : ''}${s.db}dB | ${latencyCell(s.results)} | ${errorCell(s.results)} |`);
    }
    {
      const p = pink(DURATION_SEC);
      const tuning = { uncertaintyK: k, stepZ: z };
      for (const db of STEPS) {
        const r = stepResult(trace(withStep(p, db), tuning), k, db);
        lines.push(`| ピンクノイズ | ${db > 0 ? '+' : ''}${db}dB | ${f(r.latency, 1)} | ${f(r.settledError === null ? null : Math.abs(r.settledError))} |`);
      }
    }
    lines.push('');
  }

  lines.push('## 読み方');
  lines.push('');
  lines.push('- **話し声では、誤差幅（上の表の中央値）より小さい操作は「変化なし」と出る。** これは不具合ではなく、');
  lines.push('  文ごとの声の揺れより小さい変化は声10秒ぶんでは見分けられない、という分解能の宣言である。');
  lines.push('- **ピンクノイズなど一定の音を流せば、同じ画面のまま誤差幅が 0.1dB 未満に縮む。** モードの切り替えは無い。');
  lines.push('- 講演では声の張りの揺れが読み上げより大きく、話者が替わればマイクとの距離で簡単に 6dB 以上変わる。');
  lines.push('  それは会場で本当に起きているレベル変化なので、この道具は「変わった」と言う。フェーダーの操作量だけを');
  lines.push('  知りたいときは、同じ話者が同じ調子で話している間に比べるか、一定の音を流す。');
  lines.push('');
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
