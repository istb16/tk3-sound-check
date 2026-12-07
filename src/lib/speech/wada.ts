/**
 * WADA-SNR（Kim & Stern, "Robust signal-to-noise ratio estimation based on waveform amplitude
 * distribution analysis", Interspeech 2008）。
 *
 * きれいな声の振幅をガンマ分布（形状 0.4）、雑音をガウス分布と仮定する。混ざった音の振幅から
 *   G = log(平均|x|) − 平均(log|x|)
 * を出すと、G は SNR だけで決まる（尺度に依らない）。G と SNR の対応表から SNR を読む。
 * 無音区間を探さない、`estimateSnr` とは別系統の推定である。
 *
 * 返すのは**全区間の平均パワーの比**（間も含む）で、ルームチェックの SNR（声の有効レベル ÷
 * 暗騒音）とは定義が違う。突き合わせるときは、ここから雑音のパワーだけを取り出して使う。
 *
 * #28 の候補3。検証（`validation/room-live.ts --wada`）でだけ使っている。
 */

const GAMMA_SHAPE = 0.4;
const SNR_MIN_DB = -20;
const SNR_MAX_DB = 100;
const TABLE_SAMPLES = 200_000;
const EPS = 1e-10;

/** 決まった種の一様乱数（表を作り直しても同じ値になるように） */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(u: () => number): number {
  const a = Math.max(u(), 1e-300);
  return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * u());
}

/** Marsaglia–Tsang。形状が 1 未満なので gamma(α+1)·U^(1/α) で作る */
function gammaSample(shape: number, u: () => number): number {
  const s = shape + 1;
  const d = s - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do { x = gaussian(u); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const w = u();
    if (w < 1 - 0.0331 * x ** 4 || Math.log(w) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
      return d * v * Math.pow(Math.max(u(), 1e-300), 1 / shape);
    }
  }
}

function gStat(x: ArrayLike<number>): number {
  let sumAbs = 0;
  let sumLog = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(Math.abs(x[i]), EPS);
    sumAbs += a;
    sumLog += Math.log(a);
  }
  return Math.log(sumAbs / x.length) - sumLog / x.length;
}

let table: number[] | null = null;

/** SNR −20〜100dB（1dB 刻み）での G。初回だけ作る */
function gTable(): number[] {
  if (table) return table;
  const u = mulberry32(2008);
  const speech = new Float64Array(TABLE_SAMPLES);
  const noise = new Float64Array(TABLE_SAMPLES);
  let ps = 0, pn = 0;
  for (let i = 0; i < TABLE_SAMPLES; i++) {
    speech[i] = gammaSample(GAMMA_SHAPE, u) * (u() < 0.5 ? -1 : 1);
    noise[i] = gaussian(u);
    ps += speech[i] * speech[i];
    pn += noise[i] * noise[i];
  }
  const out: number[] = [];
  const mix = new Float64Array(TABLE_SAMPLES);
  for (let snr = SNR_MIN_DB; snr <= SNR_MAX_DB; snr++) {
    const g = Math.sqrt(ps / pn / 10 ** (snr / 10));
    for (let i = 0; i < TABLE_SAMPLES; i++) mix[i] = speech[i] + g * noise[i];
    out.push(gStat(mix));
  }
  table = out;
  return out;
}

export interface WadaEstimate {
  /** 全区間の平均パワーの比[dB] */
  snrDb: number;
  /** 雑音の平均パワー（入力と同じ尺度） */
  noisePower: number;
}

export function wadaSnr(x: ArrayLike<number>): WadaEstimate | null {
  if (x.length === 0) return null;
  const t = gTable();
  const g = gStat(x);
  let snr: number;
  if (g <= t[0]) snr = SNR_MIN_DB;
  else if (g >= t[t.length - 1]) snr = SNR_MAX_DB;
  else {
    let i = 0;
    while (t[i + 1] < g) i++;
    snr = SNR_MIN_DB + i + (g - t[i]) / (t[i + 1] - t[i]);
  }
  let energy = 0;
  for (let i = 0; i < x.length; i++) energy += x[i] * x[i];
  const power = energy / x.length;
  const factor = 10 ** (snr / 10);
  return { snrDb: snr, noisePower: power / (1 + factor) };
}
