/**
 * 減衰の最尤推定（Ratnam ほか 2003、Löllmann ほか 2010）。#28 の候補5。
 *
 * 声が止まった後の自由減衰を、指数で小さくなるガウス雑音とみなす:
 *   y(n) = σ · aⁿ · w(n)、w(n) ~ N(0, 1)
 * このときの対数尤度（定数を除く）は
 *   L(a) = −N/2 · log σ̂²(a) − log a · Σ n、  σ̂²(a) = (1/N) Σ y(n)² a^(−2n)
 * で、a を振って最大のところを取る。a と RT60 は a = 10^(−3 / (RT60 · fs)) で結ばれる。
 *
 * 今の推定器（10ms ごとの dB を直線で近似）は、区間の dB 値に最小二乗で直線を引く。
 * 最尤推定は標本そのものの分布を使うので、同じ区間からでも推定の揺れが小さくなりうる。
 * それで落差が浅い減衰でも確定と言えるか——を `validation/room-rt60-ml.ts` で比べる。
 */

/** 1ms ごとにまとめて計算を軽くする。1ms の中では aⁿ を一定とみなす */
const BLOCK_SEC = 0.001;
const RT60_LO = 0.05;
const RT60_HI = 5;
const GRID = 160;

function logLikelihood(blocks: Float64Array, blockLen: number, total: number, rt60: number, sampleRate: number): number {
  const logA = (-3 / (rt60 * sampleRate)) * Math.LN10;
  let s = 0;
  for (let k = 0; k < blocks.length; k++) {
    const nMid = k * blockLen + blockLen / 2;
    s += blocks[k] * Math.exp(-2 * logA * nMid);
  }
  const sigma2 = s / total;
  const sumN = (total * (total - 1)) / 2;
  return (-total / 2) * Math.log(Math.max(sigma2, 1e-300)) - logA * sumN;
}

/** `data[start, end)` の自由減衰から RT60[秒] を最尤で推定する。短すぎれば null */
export function mlDecayRt60(data: Float32Array, start: number, end: number, sampleRate: number): number | null {
  const blockLen = Math.max(1, Math.round(sampleRate * BLOCK_SEC));
  const nBlocks = Math.floor((end - start) / blockLen);
  if (nBlocks < 20) return null;
  const blocks = new Float64Array(nBlocks);
  for (let k = 0; k < nBlocks; k++) {
    let e = 0;
    const b = start + k * blockLen;
    for (let i = 0; i < blockLen; i++) e += data[b + i] * data[b + i];
    blocks[k] = e;
  }
  const total = nBlocks * blockLen;
  const ll = (rt: number) => logLikelihood(blocks, blockLen, total, rt, sampleRate);

  // 対数で等間隔の格子で当たりを付け、黄金分割で詰める
  const ratio = Math.pow(RT60_HI / RT60_LO, 1 / (GRID - 1));
  let best = 0;
  let bestLl = -Infinity;
  for (let g = 0; g < GRID; g++) {
    const v = ll(RT60_LO * ratio ** g);
    if (v > bestLl) { bestLl = v; best = g; }
  }
  if (best === 0 || best === GRID - 1) return null; // 範囲の端に張り付いたら減衰ではない
  let lo = Math.log(RT60_LO * ratio ** (best - 1));
  let hi = Math.log(RT60_LO * ratio ** (best + 1));
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let it = 0; it < 30; it++) {
    const m1 = hi - phi * (hi - lo);
    const m2 = lo + phi * (hi - lo);
    if (ll(Math.exp(m1)) > ll(Math.exp(m2))) hi = m2; else lo = m1;
  }
  return Math.exp((lo + hi) / 2);
}
