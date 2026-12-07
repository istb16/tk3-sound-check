import { describe, expect, it } from 'vitest';
import { SpeakerChangeDetector, deltaBic } from './speaker-change.ts';

function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a * 1664525 + 1013904223) >>> 0; return (a + 0.5) / 4294967296; };
}
const gauss = (u: () => number) => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());

describe('deltaBic', () => {
  it('同じ分布なら負、平均がずれた分布なら正', () => {
    const u = rand(3);
    const make = (shift: number) => Float64Array.from({ length: 6 }, () => gauss(u) + shift);
    const same = [...Array.from({ length: 300 }, () => make(0)), ...Array.from({ length: 300 }, () => make(0))];
    const diff = [...Array.from({ length: 300 }, () => make(0)), ...Array.from({ length: 300 }, () => make(1))];
    expect(deltaBic(same, 300, 1)!).toBeLessThan(0);
    expect(deltaBic(diff, 300, 1)!).toBeGreaterThan(0);
  });
});

describe('SpeakerChangeDetector（#28 の候補4。検証用）', () => {
  it('声色の違う2つの音が続けば交代を言い、同じ音の続きでは言わない', () => {
    const sr = 16000;
    const u = rand(5);
    // 「声」の代わりに、帯域の違う雑音を 200ms ごとに大きさを揺らして鳴らす
    const voice = (sec: number, lowpass: number) => {
      const x = new Float32Array(sec * sr);
      let y = 0;
      for (let i = 0; i < x.length; i++) {
        y += lowpass * (gauss(u) - y);
        const env = 0.3 + 0.7 * Math.abs(Math.sin((Math.PI * i) / (0.2 * sr)));
        x[i] = 0.1 * env * y;
      }
      return x;
    };
    const feed = (x: Float32Array) => {
      const d = new SpeakerChangeDetector(sr);
      for (let i = 0; i + 1600 <= x.length; i += 1600) d.push(x.subarray(i, i + 1600));
      return d.changes;
    };
    const a = voice(20, 0.1);
    const b = voice(20, 0.9);
    const ab = new Float32Array(a.length + b.length);
    ab.set(a);
    ab.set(b, a.length);
    expect(feed(voice(40, 0.1))).toEqual([]);
    const c = feed(ab);
    expect(c.length).toBe(1);
    expect(c[0]).toBeGreaterThan(20);
  });
});
