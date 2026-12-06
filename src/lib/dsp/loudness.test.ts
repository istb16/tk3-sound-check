import { describe, expect, it } from 'vitest';
import {
  KWeightingFilter, ShortTermLoudness, kWeightingSections, loudnessOf, loudnessRange,
} from './loudness.ts';
import { cascadeMagnitude } from './biquad.ts';
import { sine } from '../../test-support/signals.ts';

const SR = 48000;

/** 1kHz の正弦波を dBFS（ピーク振幅基準）で */
const tone = (dbfs: number, sec: number, sr = SR) => sine(1000, sec, Math.pow(10, dbfs / 20), sr);

function concat(...xs: Float32Array[]): Float32Array {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) { out.set(x, o); o += x.length; }
  return out;
}

/** 全部流して、短時間ラウドネスの列を返す */
function shortTerms(x: Float32Array, sr = SR): number[] {
  const m = new ShortTermLoudness(sr);
  const out: number[] = [];
  for (let i = 0; i < x.length; i += 4800) {
    m.push(x.subarray(i, Math.min(x.length, i + 4800)), (b) => { if (b.shortTerm !== null) out.push(b.shortTerm); });
  }
  return out;
}

describe('K特性（ITU-R BS.1770）', () => {
  it('48kHz の係数が規格の表と一致する', () => {
    const [pre, rlb] = kWeightingSections(48000);
    expect(pre.b0).toBeCloseTo(1.53512485958697, 8);
    expect(pre.b1).toBeCloseTo(-2.69169618940638, 8);
    expect(pre.b2).toBeCloseTo(1.19839281085285, 8);
    expect(pre.a1).toBeCloseTo(-1.69065929318241, 8);
    expect(pre.a2).toBeCloseTo(0.73248077421585, 8);
    expect(rlb.a1).toBeCloseTo(-1.99004745483398, 8);
    expect(rlb.a2).toBeCloseTo(0.99007225036621, 8);
  });

  it('44.1kHz でも周波数応答は 48kHz とほぼ同じ（係数を表から写していない）', () => {
    for (const f of [100, 1000, 4000, 10000]) {
      const a = 20 * Math.log10(cascadeMagnitude(kWeightingSections(48000), 1, f, 48000));
      const b = 20 * Math.log10(cascadeMagnitude(kWeightingSections(44100), 1, f, 44100));
      expect(Math.abs(a - b)).toBeLessThan(0.05);
    }
  });

  it('1kHz・-20dBFS の正弦波（モノラル）は約 -23.0 LUFS', () => {
    const f = new KWeightingFilter(SR);
    const y = f.process(tone(-20, 5));
    let s = 0;
    for (let i = SR; i < y.length; i++) s += y[i] * y[i];
    expect(loudnessOf(s / (y.length - SR))).toBeCloseTo(-23.0, 1);
  });
});

describe('ラウドネスレンジ（EBU Tech 3342 の最小要件の試験信号）', () => {
  // 試験信号はステレオだが、LRA は差なのでモノラルでも期待値は同じ
  it('#1: -20 → -30 dBFS を 20秒ずつで 10 LU（±1）', () => {
    expect(loudnessRange(shortTerms(concat(tone(-20, 20), tone(-30, 20))))!).toBeCloseTo(10, 0);
  });
  it('#2: -20 → -15 dBFS で 5 LU（±1）', () => {
    expect(Math.abs(loudnessRange(shortTerms(concat(tone(-20, 20), tone(-15, 20))))! - 5)).toBeLessThanOrEqual(1);
  });
  it('#3: -40 → -20 dBFS で 20 LU（±1）', () => {
    expect(Math.abs(loudnessRange(shortTerms(concat(tone(-40, 20), tone(-20, 20))))! - 20)).toBeLessThanOrEqual(1);
  });
  it('#4: -50, -35, -20, -35, -50 dBFS で 15 LU（±1）', () => {
    const x = concat(tone(-50, 20), tone(-35, 20), tone(-20, 20), tone(-35, 20), tone(-50, 20));
    expect(Math.abs(loudnessRange(shortTerms(x))! - 15)).toBeLessThanOrEqual(1);
  });
  it('一定の音なら 0 LU', () => {
    expect(loudnessRange(shortTerms(tone(-20, 20)))!).toBeLessThan(0.1);
  });
  it('無音だけなら null（ゲートで全部落ちる）', () => {
    expect(loudnessRange(shortTerms(new Float32Array(SR * 10)))).toBeNull();
  });
});
