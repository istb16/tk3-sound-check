import { describe, expect, it } from 'vitest';
import {
  ANALYZE_INTERVAL_SEC, ROOM_VOLUME_M3, ROOM_WINDOW_SEC, RoomMeter,
  rateReverb, rateSnr, targetRt60Sec,
} from './room.ts';
import { decayingTalk } from '../../test-support/signals.ts';

const SR = 16000;

/** 0.1秒ずつ流し、解析のたびの state を集める */
function run(signal: Float32Array, meter = new RoomMeter(SR)) {
  const chunk = SR / 10;
  const states = [];
  for (let i = 0; i + chunk <= signal.length; i += chunk) {
    if (meter.push(signal.subarray(i, i + chunk))) states.push(meter.state);
  }
  return states;
}

describe('目安と評価', () => {
  it('目安の残響時間は DIN 18041 A3 の式 0.32·lg V − 0.17（250m³ でおよそ 0.6秒）', () => {
    expect(targetRt60Sec(250)).toBeCloseTo(0.597, 2);
    expect(targetRt60Sec(ROOM_VOLUME_M3.medium)).toBeCloseTo(0.79, 2);
  });

  it('目安の 1.2倍までは目安どおり、1.6倍までは長め、それより上は響きすぎ', () => {
    const t = targetRt60Sec(ROOM_VOLUME_M3.medium);
    expect(rateReverb(t * 1.19, 'medium')).toBe('ok');
    expect(rateReverb(t * 1.5, 'medium')).toBe('long');
    expect(rateReverb(t * 1.7, 'medium')).toBe('too-long');
    // 同じ残響でも、狭い部屋ほど厳しく評価する
    expect(rateReverb(0.9, 'large')).toBe('ok');
    expect(rateReverb(0.9, 'small')).toBe('long');
  });

  it('SNR の境界は音質チェックのノイズ軸と同じ 25dB / 15dB', () => {
    expect(rateSnr(25)).toBe('good');
    expect(rateSnr(24.9)).toBe('usable');
    expect(rateSnr(15)).toBe('usable');
    expect(rateSnr(14.9)).toBe('poor');
  });
});

describe('RoomMeter', () => {
  it(`${ANALYZE_INTERVAL_SEC}秒ごとに解析し、窓が埋まるまでの残りを数える`, () => {
    const states = run(decayingTalk(10, SR, 0.8, 1));
    expect(states).toHaveLength(10 / ANALYZE_INTERVAL_SEC);
    expect(states[0].windowRemainingSec).toBeCloseTo(ROOM_WINDOW_SEC - ANALYZE_INTERVAL_SEC, 5);
    expect(states.at(-1)!.analyses).toBe(states.length);
  });

  it('既知の残響時間を窓が埋まった後に確定値として当てる', () => {
    const states = run(decayingTalk(ROOM_WINDOW_SEC + 10, SR, 0.8, 2));
    const settled = states.filter((s) => s.windowRemainingSec === 0);
    expect(settled.length).toBeGreaterThan(0);
    for (const s of settled) {
      expect(s.rt60Confident).toBe(true);
      expect(s.rt60Sec!).toBeGreaterThan(0.65);
      expect(s.rt60Sec!).toBeLessThan(0.95);
    }
  });

  it('窓がひと回りしても（古い順に並べ直しても）推定は崩れない', () => {
    const states = run(decayingTalk(ROOM_WINDOW_SEC * 2 + 10, SR, 1.2, 3));
    const late = states.slice(-5);
    for (const s of late) {
      expect(s.rt60Sec!).toBeGreaterThan(1.0);
      expect(s.rt60Sec!).toBeLessThan(1.4);
    }
  });

  it('暗騒音が大きいほど SNR は低く出る', () => {
    const quiet = run(decayingTalk(30, SR, 0.6, 4, { snrDb: 35 })).at(-1)!;
    const noisy = run(decayingTalk(30, SR, 0.6, 4, { snrDb: 12 })).at(-1)!;
    expect(quiet.snrDb!).toBeGreaterThan(noisy.snrDb! + 10);
    expect(rateSnr(noisy.snrDb!)).toBe('poor');
  });
});
