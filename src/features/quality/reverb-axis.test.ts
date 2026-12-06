import { describe, expect, it } from 'vitest';
import { analyzeSamples } from './AudioAnalyzer.ts';

/**
 * 音質チェックは残響を採点しない（#16）。残響時間は部屋の性質で、マイクを替えても
 * 直らないので、会場側のルームチェックで測る。
 *
 * ここで守るのは「残響が長い部屋で録っても、マイク側の判定が残響のせいで
 * 下がらない」こと。以前は残響軸（20点）があり、同じマイク・同じ置き方でも
 * 響く部屋で録るだけで判定が落ちていた。
 */

const SR = 16000;

/** 決定的な擬似乱数 (mulberry32)。[-1, 1) */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/** 発話バーストと既知の減衰率の残響尾 */
function decayingBursts(rt60Sec: number, bursts = 8): Float32Array {
  const burstSec = 0.4, pauseSec = 1.2, amp = 0.1;
  const total = Math.floor((burstSec + pauseSec) * bursts * SR);
  const data = new Float32Array(total);
  const rnd = rng(12345);
  const decay = Math.log(1000) / rt60Sec;
  let pos = 0;
  for (let b = 0; b < bursts; b++) {
    for (let i = 0; i < Math.floor(burstSec * SR) && pos < total; i++, pos++) data[pos] = amp * rnd();
    for (let i = 0; i < Math.floor(pauseSec * SR) && pos < total; i++, pos++) {
      data[pos] = amp * Math.exp(-decay * (i / SR)) * rnd();
    }
  }
  const floor = Math.pow(10, -60 / 20);
  const rnd2 = rng(999);
  for (let i = 0; i < total; i++) data[i] += floor * rnd2();
  return data;
}

describe('音質チェックは残響を採点しない', () => {
  it('残響が長い部屋で録っても、残響を理由に判定も総合点も下がらない', () => {
    const dry = analyzeSamples(decayingBursts(0.3), SR);
    const wet = analyzeSamples(decayingBursts(1.2), SR);
    // 残響が限定要因として挙がることは無い（そもそも軸が無い）
    expect(['noise', 'frequency', 'volume', 'clip', null]).toContain(wet.verdict.limitingAxis);
    // 残響の尾を暗騒音に数えないので、ノイズ軸も残響で崩れない
    expect(Math.abs(wet.noise - dry.noise)).toBeLessThanOrEqual(3);
    expect(wet.overall).toBeGreaterThanOrEqual(dry.overall - 5);
  });

  it('残響の助言は出さない（部屋の響きはルームチェックの担当）', () => {
    const wet = analyzeSamples(decayingBursts(1.2), SR);
    expect(wet.advice.map((a) => a.code).some((c) => c.startsWith('reverb'))).toBe(false);
  });

  it('残響時間の推定そのものは続ける（SNR の補正に要る）', () => {
    const wet = analyzeSamples(decayingBursts(1.2), SR);
    expect(wet.rt60Sec).not.toBeNull();
  });
});
