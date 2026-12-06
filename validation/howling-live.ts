/**
 * ハウリングチェックの実測: 実際にループが回って鳴くハウリングを、いまの検出器と
 * 文献の特徴量を足した変種で、取りこぼし・空振りがどれだけ違うか（#16 の F）。
 *
 *   node validation/howling-live.ts
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`（fixtures/vctk/）。
 *
 * **ハウリングは注入せず、ループを回して起こす。** 話し手の声 → マイク → PA の利得 →
 * スピーカー → 部屋（合成のインパルス応答）→ マイク、の閉じたループを 1 サンプルずつ
 * 計算する。アンプは tanh で飽和させる（鳴ききると倍音が生える）。
 * 合成トーンの注入は狭帯域・定常のハウリングしか表さない（Mounir et al. 2025）ので、
 * 立ち上がり・飽和・部屋の色付けを含むものを作る。
 *
 * - 陽性: 安定な利得（余裕 −6dB）から、ある時刻に限界より +1/+2/+4dB 上げ、
 *   0.5/1/2 秒後に戻す（オペレーターが気づいて下げる）。上げている間に、不安定な周波数の
 *   帯域の出力が上げる前より 10dB 以上大きくなったものだけを「鳴いた」と数える
 * - 陰性: 鳴かない利得（余裕 −6/−3/−1.5dB）。余裕が小さいほど部屋の響きが特定の周波数で
 *   尾を引く（「鳴きかけ」）。ここで鳴いたと言うのが、この道具がいちばん避けたい空振り
 *
 * 部屋とスピーカーは話者ごとに乱数で変える。検出は製品と同じ 48kHz に上げてから行う。
 *
 * 出力: validation/howling-live.md （git管理下）
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { decodeWav } from './lib/wav.ts';
import { resample } from './lib/dsp.ts';
import { makeRng } from './lib/rng.ts';
import { ROOT } from './lib/paths.ts';
import { HowlingDetector, type HowlingTuning } from '../src/features/howling/detector.ts';
import { fft } from '../src/lib/dsp/fft.ts';

const DIR = resolve(ROOT, 'fixtures', 'vctk');
const OUT = resolve(ROOT, 'validation', 'howling-live.md');
const SR = 16000;
const DET_SR = 48000;
const TALK_SEC = 30;
const STEP_AT_SEC = 15;

const TUNE = ['p234', 'p237', 'p245', 'p248', 'p263', 'p272'];
const HOLDOUT = ['p241', 'p251', 'p260', 'p281', 'p299', 'p305'];

// --------------------------------------------------------------------------
// 素材
// --------------------------------------------------------------------------

function load(path: string): Float32Array {
  const b = readFileSync(path);
  const w = decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  return w.samples;
}

function trim(x: Float32Array): Float32Array {
  const win = 320;
  let peak = 0;
  const lv: number[] = [];
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += x[j] * x[j];
    const r = Math.sqrt(s / win);
    lv.push(r);
    if (r > peak) peak = r;
  }
  let a = 0, b = lv.length - 1;
  while (a < b && lv[a] < peak * 0.03) a++;
  while (b > a && lv[b] < peak * 0.03) b--;
  return x.slice(a * win, (b + 1) * win);
}

function talk(spk: string, seed: number): Float32Array {
  const files = readdirSync(DIR).filter((f) => f.startsWith(`vctk-files-${spk}-`)).sort();
  const rng = makeRng(seed);
  const out = new Float32Array(TALK_SEC * SR);
  let n = 0;
  for (const f of files) {
    if (n >= out.length) break;
    const u = trim(load(resolve(DIR, f)));
    out.set(u.subarray(0, Math.max(0, Math.min(u.length, out.length - n))), n);
    n += u.length + Math.round((0.3 + rng() * 1.2) * SR);
  }
  // 声の大きさをそろえる（rms 0.05）
  let s = 0;
  for (const v of out) s += v * v;
  const g = 0.05 / Math.sqrt(s / out.length);
  return out.map((v) => v * g);
}

function gaussian(rng: () => number): number {
  const u = rng() || 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/**
 * スピーカーからマイクまでのループの応答（16kHz）。遅れ 4〜8ms の直接音と、
 * 指数減衰する反射（RT60 0.5〜0.9秒、最初の 60ms）。スピーカーとマイクの帯域
 * （150Hz〜6kHz）も含める。
 */
function loopResponse(seed: number): Float32Array {
  const rng = makeRng(seed);
  const len = Math.round(0.06 * SR);
  const h = new Float32Array(len);
  const delay = Math.round((0.004 + rng() * 0.004) * SR);
  const rt = 0.5 + rng() * 0.4;
  const decay = Math.log(1000) / (rt * SR);
  h[delay] = 1;
  for (let i = delay + 1; i < len; i++) h[i] = 0.35 * gaussian(rng) * Math.exp(-decay * (i - delay));
  // 帯域: 2次の HPF 150Hz と LPF 6kHz（双一次、RBJ）
  const biq = (kind: 'lp' | 'hp', f0: number) => {
    const w = (2 * Math.PI * f0) / SR, al = Math.sin(w) / Math.SQRT2, c = Math.cos(w), a0 = 1 + al;
    const b0 = kind === 'lp' ? (1 - c) / 2 : (1 + c) / 2, b1 = kind === 'lp' ? 1 - c : -(1 + c);
    return [b0 / a0, b1 / a0, b0 / a0, (-2 * c) / a0, (1 - al) / a0];
  };
  for (const [b0, b1, b2, a1, a2] of [biq('hp', 150), biq('lp', 6000)]) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < len; i++) {
      const x = h[i];
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      h[i] = y;
    }
  }
  return h;
}

/** ループの応答の振幅スペクトル（周波数[Hz]ごと） */
function loopSpectrum(h: Float32Array): { hz: number[]; mag: number[] } {
  const N = 32768;
  const re = new Float32Array(N), im = new Float32Array(N);
  re.set(h);
  fft(re, im);
  const hz: number[] = [], mag: number[] = [];
  for (let k = 1; k < N / 2; k++) { hz.push((k * SR) / N); mag.push(Math.hypot(re[k], im[k])); }
  return { hz, mag };
}

/**
 * 閉じたループを回す。`gainAt(n)` はそのサンプルでの PA の利得。
 * 返すのは客席で聞こえる音（スピーカーの出力に、少しの暗騒音）。
 */
function runLoop(x: Float32Array, h: Float32Array, gainAt: (n: number) => number, seed: number): Float32Array {
  const len = h.length;
  const spk = new Float32Array(x.length);
  // h の非ゼロの始まり（遅れ）より前は使わないので、そこから畳み込む
  let first = 0;
  while (first < len && h[first] === 0) first++;
  for (let n = 0; n < x.length; n++) {
    let fb = 0;
    const kmax = Math.min(len - 1, n);
    for (let k = first; k <= kmax; k++) fb += h[k] * spk[n - k];
    const mic = x[n] + fb;
    // アンプの飽和。小さい信号ではほぼ線形
    spk[n] = Math.tanh(gainAt(n) * mic * 2) / 2;
  }
  const rng = makeRng(seed);
  return spk.map((v) => v + 0.0005 * gaussian(rng));
}

// --------------------------------------------------------------------------
// 判定
// --------------------------------------------------------------------------

interface Variant { label: string; tuning: HowlingTuning; }

const VARIANTS: Variant[] = [
  { label: 'いまの検出器（突出＋連続3フレーム＋倍音列）', tuning: {} },
  { label: '＋ IMSD（5フレーム、≤1dB）', tuning: { imsd: { frames: 5, maxDb: 1 } } },
  { label: '＋ IMSD（5フレーム、≤2dB）', tuning: { imsd: { frames: 5, maxDb: 2 } } },
  { label: '＋ IMSD（3フレーム、≤2dB）', tuning: { imsd: { frames: 3, maxDb: 2 } } },
  { label: '持続で1フレームの抜けを許す（IPMP 寄り）', tuning: { persistenceMisses: 1 } },
  { label: '突出の閾値を 18dB に下げる', tuning: { prominenceDb: 18 } },
  { label: '持続を 2フレームに縮める', tuning: { sustainFrames: 2 } },
];

/** 検出器に流し、発振と言った区間 [開始秒, 終了秒, 周波数] を返す */
function detect(y48: Float32Array, tuning: HowlingTuning): { start: number; end: number; hz: number }[] {
  const det = new HowlingDetector(DET_SR, tuning);
  const out: { start: number; end: number; hz: number }[] = [];
  let cur: { start: number; end: number; hz: number } | null = null;
  const CH = 4096;
  for (let i = 0; i < y48.length; i += CH) {
    if (!det.push(y48.subarray(i, Math.min(y48.length, i + CH)))) continue;
    const t = (i + CH) / DET_SR;
    const s = det.state;
    if (s.ringing && s.freqHz !== null) {
      if (!cur) { cur = { start: t, end: t, hz: s.freqHz }; out.push(cur); }
      cur.end = t;
    } else cur = null;
  }
  return out;
}

/** 不安定な周波数（利得 × |H| ≥ 1）の集合を、周波数の区間で返す */
function unstableBands(spec: { hz: number[]; mag: number[] }, gain: number): [number, number][] {
  const out: [number, number][] = [];
  let a = -1;
  spec.mag.forEach((m, i) => {
    const on = gain * m >= 1;
    if (on && a < 0) a = i;
    if (!on && a >= 0) { out.push([spec.hz[a], spec.hz[i - 1]]); a = -1; }
  });
  if (a >= 0) out.push([spec.hz[a], spec.hz[spec.hz.length - 1]]);
  return out;
}

const near = (hz: number, bands: [number, number][]) => bands.some(([a, b]) => hz >= a * 0.97 && hz <= b * 1.03);

/** その周波数（±3%）でのループ利得の最大[dB]。鳴きかけかどうかの判定に使う */
function loopGainDb(spec: { hz: number[]; mag: number[] }, gain: number, hz: number): number {
  let m = 0;
  spec.hz.forEach((f, i) => { if (f >= hz * 0.97 && f <= hz * 1.03 && spec.mag[i] > m) m = spec.mag[i]; });
  return 20 * Math.log10(gain * m + 1e-20);
}

/** その区間の、不安定な周波数あたりの出力パワー（16kHz の信号から） */
function bandPower(y: Float32Array, t0: number, t1: number, bands: [number, number][]): number {
  const N = 4096;
  let total = 0, frames = 0;
  for (let s = Math.round(t0 * SR); s + N <= Math.round(t1 * SR); s += N / 2) {
    const re = new Float32Array(N), im = new Float32Array(N);
    for (let i = 0; i < N; i++) re[i] = y[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      const hz = (k * SR) / N;
      if (near(hz, bands)) total += re[k] * re[k] + im[k] * im[k];
    }
    frames++;
  }
  return frames > 0 ? total / frames : 0;
}

// --------------------------------------------------------------------------
// 実行
// --------------------------------------------------------------------------

interface Tally { trials: number; howled: number; caught: number; rightFreq: number; latency: number[]; falseAlarms: number; falseTrials: number; nearRing: number; }
const newTally = (): Tally => ({ trials: 0, howled: 0, caught: 0, rightFreq: 0, latency: [], falseAlarms: 0, falseTrials: 0, nearRing: 0 });

const MARGINS_OVER = [1, 2, 4];
const HOLDS = [0.5, 1, 2];
const MARGINS_SAFE = [-6, -3, -1.5];

function runSet(speakers: readonly string[]): { pos: Map<string, Tally>; neg: Map<string, Tally> } {
  const pos = new Map(VARIANTS.map((v) => [v.label, newTally()]));
  const neg = new Map(VARIANTS.map((v) => [v.label, newTally()]));
  speakers.forEach((spk, si) => {
    const x = talk(spk, 10 + si);
    const h = loopResponse(100 + si);
    const spec = loopSpectrum(h);
    // 声の帯域（200Hz〜6kHz）の中の最大で限界を決める
    let maxMag = 0;
    spec.hz.forEach((hz, i) => { if (hz >= 150 && hz <= 6500 && spec.mag[i] > maxMag) maxMag = spec.mag[i]; });
    const g0 = 1 / maxMag;
    const db = (d: number) => g0 * Math.pow(10, d / 20);

    // 陰性: 鳴かない利得
    for (const m of MARGINS_SAFE) {
      const y = runLoop(x, h, () => db(m), 7 + si);
      const y48 = resample(y, SR, DET_SR);
      for (const v of VARIANTS) {
        const t = neg.get(v.label)!;
        const ev = detect(y48, v.tuning);
        t.trials++;
        t.falseAlarms += ev.length;
        if (ev.length > 0) t.falseTrials++;
      }
    }

    // 陽性: 一時的に限界を超える
    for (const m of MARGINS_OVER) {
      for (const hold of HOLDS) {
        const a = STEP_AT_SEC * SR, b = (STEP_AT_SEC + hold) * SR;
        const y = runLoop(x, h, (n) => (n >= a && n < b ? db(m) : db(-6)), 7 + si);
        const bands = unstableBands(spec, db(m));
        const before = bandPower(y, STEP_AT_SEC - 3, STEP_AT_SEC, bands);
        const during = bandPower(y, STEP_AT_SEC + Math.max(0, hold - 0.4), STEP_AT_SEC + hold + 0.1, bands);
        const howled = during > before * 10;
        const y48 = resample(y, SR, DET_SR);
        for (const v of VARIANTS) {
          const t = pos.get(v.label)!;
          t.trials++;
          const ev = detect(y48, v.tuning);
          // 上げる前に言ったもの、鳴きの周波数でないものは空振り
          const win = ev.filter((e) => e.start >= STEP_AT_SEC && e.start <= STEP_AT_SEC + hold + 1.5);
          const outside = ev.filter((e) => !win.includes(e) || !near(e.hz, bands));
          // 鳴きとは別の周波数でも、上げている間にループ利得が −2dB 以上ある周波数なら
          // 「鳴きかけて尾を引いた」で、オペレーターが削りたい周波数そのもの。空振りと分けて数える
          const ringing = outside.filter((e) => win.includes(e) && loopGainDb(spec, db(m), e.hz) >= -2);
          t.nearRing += ringing.length;
          const wrong = outside.filter((e) => !ringing.includes(e));
          t.falseAlarms += wrong.length;
          if (wrong.length > 0) t.falseTrials++;
          if (!howled) continue;
          t.howled++;
          if (win.length > 0) {
            t.caught++;
            t.latency.push(win[0].start - STEP_AT_SEC);
            if (win.some((e) => near(e.hz, bands))) t.rightFreq++;
          }
        }
      }
    }
    console.log(`  ${spk} 済み`);
  });
  return { pos, neg };
}

const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null);
const f = (v: number | null, d = 1) => (v === null ? '—' : v.toFixed(d));

function report(): void {
  const lines: string[] = [];
  lines.push('# 実測: ハウリングの検出基準の比較（ループを回して鳴かせたハウリング）');
  lines.push('');
  lines.push('`node validation/howling-live.ts` の出力。**この文書は生成物である。**');
  lines.push('');
  lines.push('話し手の声（VCTK）を閉じたループ（マイク → PA の利得 → 飽和するアンプ → 部屋 → マイク）に通して');
  lines.push('鳴かせる。部屋は直接音 4〜8ms と RT60 0.5〜0.9 秒の反射（最初の 60ms）、スピーカーとマイクの帯域は 150Hz〜6kHz。');
  lines.push('検出は製品と同じ 48kHz に上げて行う。');
  lines.push('');
  lines.push(`- 陽性: 余裕 −6dB の利得から、${STEP_AT_SEC} 秒の時点で限界より +${MARGINS_OVER.join('/+')}dB 上げ、${HOLDS.join('/')} 秒後に戻す。`);
  lines.push('  上げている間に不安定な周波数の出力が 10dB 以上育ったものだけを「鳴いた」と数える');
  lines.push(`- 陰性: 鳴かない利得（余裕 ${MARGINS_SAFE.join('/')}dB）。余裕が小さいほど特定の周波数が尾を引く（鳴きかけ）`);
  lines.push('- 「捕まえた」は上げてから戻した 1.5 秒後までに発振と言ったもの。「周波数も正しい」は不安定な周波数の ±3% 以内');
  lines.push('- 「鳴きかけを指した」は、陽性で上げている間に、不安定ではないがループ利得が −2dB 以上ある周波数を指したもの。');
  lines.push('  部屋が特定の周波数で長く尾を引いている状態で、オペレーターが削りたい周波数そのものなので空振りと分けた');
  lines.push('- 「空振り」は陰性で発振と言った件数と、陽性で上げる前・どちらでもない周波数で言った件数');
  lines.push('');
  for (const [title, speakers] of [['調整用', TUNE], ['確認用（ホールドアウト）', HOLDOUT]] as const) {
    console.log(title);
    const { pos, neg } = runSet(speakers);
    lines.push(`## ${title}: ${speakers.join(' / ')}`);
    lines.push('');
    lines.push('| 変種 | 鳴いた試行 | 捕まえた | 周波数も正しい | 捕まえるまで（中央値） | 鳴きかけを指した | 空振り（陰性） | 空振り（陽性の中） |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const v of VARIANTS) {
      const p = pos.get(v.label)!, n = neg.get(v.label)!;
      lines.push(`| ${v.label} | ${p.howled}/${p.trials} | ${p.caught}/${p.howled} | ${p.rightFreq}/${p.howled} | ${f(med(p.latency), 2)} 秒 | ${p.nearRing} 件 | ${n.falseAlarms} 件（${n.falseTrials}/${n.trials} 試行） | ${p.falseAlarms} 件 |`);
    }
    lines.push('');
  }
  writeFileSync(OUT, lines.join('\n'));
  console.log(`書き出し: ${OUT}`);
}

if (!existsSync(DIR) || readdirSync(DIR).length === 0) {
  console.error(`素材がありません: ${DIR}`);
  console.error('npm run fetch-corpus -- --source=vctk-files --limit=90');
  process.exit(1);
}
report();
