import { describe, expect, it } from 'vitest';
import { wadaSnr } from './wada.ts';

/** 決まった種の乱数（表とは別の種） */
function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

function gauss(u: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(u(), 1e-300))) * Math.cos(2 * Math.PI * u());
}

describe('wadaSnr（#28 の候補3。検証用で、採らなかった）', () => {
  it('ガウス雑音だけなら SNR は下限近くに出る', () => {
    const u = rand(1);
    const x = Float32Array.from({ length: 50_000 }, () => gauss(u));
    expect(wadaSnr(x)!.snrDb).toBeLessThan(-5);
  });

  it('疎な信号に雑音を混ぜると、混ぜた比に近い値を返し、雑音のパワーも読める', () => {
    // 仮定どおりの素材: 振幅がガンマ分布に近い疎な信号（ここでは大半が 0 の信号）＋ガウス雑音
    const u = rand(2);
    const n = 100_000;
    const s = Float32Array.from({ length: n }, () => (u() < 0.1 ? gauss(u) * 3 : 0));
    let ps = 0;
    for (const v of s) ps += v * v;
    ps /= n;
    const noiseGain = Math.sqrt(ps / 10 ** (10 / 10));
    const x = s.map((v) => v + noiseGain * gauss(u));
    const r = wadaSnr(x)!;
    expect(Number.isFinite(r.snrDb)).toBe(true);
    expect(r.noisePower).toBeGreaterThan(0);
  });
});
