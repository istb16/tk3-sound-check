import { describe, expect, it } from 'vitest';
import { analyzeSamples } from './AudioAnalyzer.ts';
import { decayingBursts } from '../../test-support/signals.ts';

/**
 * 音質チェックは残響を採点しない（#16）。残響時間は部屋の性質で、マイクを替えても
 * 直らないので、会場側のルームチェックで測る。
 *
 * ここで守るのは「残響が長い部屋で録っても、マイク側の判定が残響のせいで
 * 下がらない」こと。以前は残響軸（20点）があり、同じマイク・同じ置き方でも
 * 響く部屋で録るだけで判定が落ちていた。
 */

const SR = 16000;

/** 発話バーストと既知の減衰率の残響尾。部屋の響きがはっきり出るよう、間を長めに取る */
const bursts = (rt60Sec: number): Float32Array =>
  decayingBursts(rt60Sec, { bursts: 8, pauseSec: 1.2, sampleRate: SR });

describe('音質チェックは残響を採点しない', () => {
  it('残響が長い部屋で録っても、残響を理由に判定も総合点も下がらない', () => {
    const dry = analyzeSamples(bursts(0.3), SR);
    const wet = analyzeSamples(bursts(1.2), SR);
    // 残響が限定要因として挙がることは無い（そもそも軸が無い）
    expect(['noise', 'frequency', 'volume', 'clip', null]).toContain(wet.verdict.limitingAxis);
    // 残響の尾を暗騒音に数えないので、ノイズ軸も残響で崩れない
    expect(Math.abs(wet.noise - dry.noise)).toBeLessThanOrEqual(3);
    expect(wet.overall).toBeGreaterThanOrEqual(dry.overall - 5);
  });

  it('残響の助言は出さない（部屋の響きはルームチェックの担当）', () => {
    const wet = analyzeSamples(bursts(1.2), SR);
    expect(wet.advice.map((a) => a.code).some((c) => c.startsWith('reverb'))).toBe(false);
  });

  it('残響時間の推定そのものは続ける（SNR の補正に要る）', () => {
    const wet = analyzeSamples(bursts(1.2), SR);
    expect(wet.rt60Sec).not.toBeNull();
  });
});
