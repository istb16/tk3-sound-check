import { describe, expect, it } from 'vitest';
import { mlDecayRt60 } from './rt60-ml.ts';

function decay(rt60: number, sec: number, sr: number, seed: number): Float32Array {
  let a = seed >>> 0;
  const u = () => { a = (a * 1664525 + 1013904223) >>> 0; return (a + 0.5) / 4294967296; };
  const out = new Float32Array(Math.round(sec * sr));
  const k = (-3 * Math.LN10) / (rt60 * sr);
  for (let n = 0; n < out.length; n++) {
    const g = Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
    out[n] = g * Math.exp(k * n);
  }
  return out;
}

describe('mlDecayRt60（#28 の候補5。検証用で、採らなかった）', () => {
  it('指数で小さくなるガウス雑音から、RT60 を当てる', () => {
    for (const rt of [0.5, 1.0, 2.0]) {
      const x = decay(rt, rt / 3, 16000, 7); // 20dB ぶんの減衰
      expect(mlDecayRt60(x, 0, x.length, 16000)!).toBeCloseTo(rt, 1);
    }
  });

  it('区間が短すぎれば null', () => {
    expect(mlDecayRt60(new Float32Array(100), 0, 100, 16000)).toBeNull();
  });
});
