import { describe, expect, it } from 'vitest';
import {
  MOD_FREQS_HZ, STI_BANDS_HZ, estimateSti, impulseResponseMtf, rateSti, statisticalMtf, stiFromMtf,
} from './sti.ts';

const BANDS = [125, 250, 500, 1000, 2000, 4000];
const flat = (db: number) => BANDS.map(() => db);

describe('STI（統計的な部屋のモデル）', () => {
  it('残響が無く暗騒音も無ければ 1', () => {
    expect(estimateSti(0, BANDS, flat(60))!).toBeCloseTo(1, 3);
  });

  it('暗騒音が声より 15dB 以上大きければ 0', () => {
    expect(estimateSti(0, BANDS, flat(-20))!).toBeCloseTo(0, 3);
  });

  it('暗騒音が無いときの残響だけの値は、よく知られた目安の範囲（1秒で 0.5〜0.7、2秒で 0.4〜0.55）', () => {
    const s1 = estimateSti(1.0, BANDS, flat(60))!;
    const s2 = estimateSti(2.0, BANDS, flat(60))!;
    expect(s1).toBeGreaterThan(0.5);
    expect(s1).toBeLessThan(0.7);
    expect(s2).toBeGreaterThan(0.4);
    expect(s2).toBeLessThan(0.55);
  });

  it('響きが長いほど、SNR が低いほど下がる', () => {
    expect(estimateSti(1.5, BANDS, flat(20))!).toBeLessThan(estimateSti(0.8, BANDS, flat(20))!);
    expect(estimateSti(1.0, BANDS, flat(5))!).toBeLessThan(estimateSti(1.0, BANDS, flat(20))!);
  });

  it('分けられない帯域があれば出さない（推測で埋めない）', () => {
    const snr: (number | null)[] = flat(20);
    snr[1] = null;
    expect(estimateSti(1.0, BANDS, snr)).toBeNull();
  });

  it('8k 帯は 4k 帯の SNR を使う', () => {
    const a = flat(20);
    const b = [...a];
    b[5] = 0; // 4k 帯だけ悪い → 8k 帯も悪くなるので、4k だけの差より下がる
    const drop = estimateSti(0, BANDS, a)! - estimateSti(0, BANDS, b)!;
    expect(drop).toBeGreaterThan(0.224 * 0.4); // 4k の重みぶんより大きい
  });

  it('区分は IEC 60268-16 の境界で変わる', () => {
    expect(rateSti(0.29)).toBe('bad');
    expect(rateSti(0.3)).toBe('poor');
    expect(rateSti(0.45)).toBe('fair');
    expect(rateSti(0.6)).toBe('good');
    expect(rateSti(0.75)).toBe('excellent');
  });
});

describe('STI — インパルス応答からの間接法（検証の真値に使う）', () => {
  it('指数減衰する応答では、統計的なモデルの式と一致する', () => {
    const sr = 8000, T = 1.0;
    const h = new Float32Array(sr * 3);
    for (let i = 0; i < h.length; i++) h[i] = Math.exp((-6.9 * i) / (T * sr));
    for (const f of [0.63, 2, 8, 12.5]) {
      expect(impulseResponseMtf(h, sr, 60, f)).toBeCloseTo(statisticalMtf(T, 60, f), 2);
    }
  });

  it('直接音が強いと、統計的なモデルより変調が残る（この目安は低めに出る）', () => {
    const sr = 8000, T = 1.0;
    const h = new Float32Array(sr * 3);
    for (let i = 1; i < h.length; i++) h[i] = 0.02 * Math.exp((-6.9 * i) / (T * sr));
    h[0] = 1;
    const m = STI_BANDS_HZ.map(() => MOD_FREQS_HZ.map((f) => impulseResponseMtf(h, sr, 60, f)));
    expect(stiFromMtf(m)).toBeGreaterThan(estimateSti(T, BANDS, flat(60))!);
  });
});
