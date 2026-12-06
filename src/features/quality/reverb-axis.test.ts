import { describe, expect, it } from 'vitest';
import { analyzeSamples } from './AudioAnalyzer.ts';

/**
 * 残響軸の採点の扱い。推定器そのものの検査は lib/speech/estimators.test.ts にある
 * （推定器はルームチェックと共有するので lib に移した）。ここに残すのは
 * 「測れない・根拠が薄い残響を、音質チェックがどう採点するか」だけである。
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

/** 発話バーストと既知の減衰率の残響尾（estimators.test.ts と同じ形） */
function decayingBursts(rt60Sec: number, bursts: number): Float32Array {
  const burstSec = 0.4, pauseSec = 0.7, amp = 0.1;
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

describe('残響軸の採点', () => {
  it('減衰イベントが少なければ参考値にし、満点は与えない', () => {
    // 実測（4話者・43条件）では、イベントが4件未満だと誤差が3.7倍になる
    const res = analyzeSamples(decayingBursts(0.5, 3), SR);
    expect(res.unreliable).toContain('reverb');
    // 参考値でも満点は与えない（測れていない軸で good を出さないため）
    expect(res.verdict.level).not.toBe('good');
  });

  it('測定不能なら残響軸を参考値として扱い、満点は与えない', () => {
    const rnd = rng(2);
    const data = new Float32Array(SR * 4);
    for (let i = 0; i < data.length; i++) data[i] = 0.1 * rnd();
    const res = analyzeSamples(data, SR);
    expect(res.rt60Sec).toBeNull();
    expect(res.unreliable).toContain('reverb');
    expect(res.advice.some((a) => a.code === 'reverb-unmeasurable')).toBe(true);
  });
});
