/**
 * 会場の合成（残響・暗騒音）。会場側の検証スクリプトが共有する。
 *
 * どれも決定的（同じ seed なら同じ出力）。検証の表を誰でも再生成できるように。
 */

import { fftConvolve } from './dsp.ts';
import { makeRng } from './rng.ts';

/** 正規乱数（Box–Muller） */
export function gaussian(rng: () => number): number {
  const u = rng() || 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** ピンクノイズ（Paul Kellet の係数）。大きさはそろえていない */
export function pinkNoise(n: number, seed: number): Float32Array {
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

/**
 * RT60 秒の指数減衰ノイズのインパルス応答。DRR は直接音エネルギー ÷ 残響エネルギー[dB]。
 * 応答の長さは RT60 の 1.2 倍。周波数によらず同じ減衰（帯域ごとの残響時間は同じ）。
 */
export function roomImpulseResponse(rt60: number, drrDb: number, seed: number, sampleRate: number): Float32Array {
  const rng = makeRng(seed);
  const len = Math.round(rt60 * 1.2 * sampleRate);
  const ir = new Float32Array(len);
  const decay = Math.log(1000) / (rt60 * sampleRate);
  let e = 0;
  for (let i = 1; i < len; i++) { ir[i] = gaussian(rng) * Math.exp(-decay * i); e += ir[i] * ir[i]; }
  const g = Math.pow(10, -drrDb / 20) / Math.sqrt(e);
  for (let i = 1; i < len; i++) ir[i] *= g;
  ir[0] = 1;
  return ir;
}

/** `roomImpulseResponse` を畳み込む */
export function reverberate(x: Float32Array, rt60: number, drrDb: number, seed: number, sampleRate: number): Float32Array {
  return fftConvolve(x, roomImpulseResponse(rt60, drrDb, seed, sampleRate)).subarray(0, x.length);
}

/**
 * 有効音声レベル[線形パワー]。800 サンプル（16kHz で 50ms）のフレームのうち、
 * p95 から 25dB 以内の平均パワー（ITU-T P.56 の考え方）。
 */
export function activePower(x: Float32Array): number {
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

/**
 * ピンクノイズの暗騒音を、声の大きさ `refPower` に対して `snrDb` で足す。
 * 基準を引数にするのは、会場の暗騒音が話者や区間ごとに変わらないことを表せるようにするため。
 */
export function addNoise(x: Float32Array, snrDb: number, refPower: number, seed: number): Float32Array {
  const n = pinkNoise(x.length, seed);
  let pn = 0;
  for (const v of n) pn += v * v;
  pn /= n.length;
  const g = Math.sqrt(refPower / pn / Math.pow(10, snrDb / 10));
  return x.map((v, i) => v + n[i] * g);
}
