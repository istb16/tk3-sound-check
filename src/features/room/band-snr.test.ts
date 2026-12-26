import { describe, expect, it } from 'vitest';
import { BandSnrMeter, BAND_SNR_CALL_DB, BAND_SNR_MAX_DB } from './band-snr.ts';
import { BiquadCascade, lowpassRbj, type Biquad } from '../../lib/dsp/biquad.ts';
import { pinkNoise, swayingTalk } from '../../test-support/signals.ts';

const SR = 16000;

const lowpass = (f0: number): Biquad => lowpassRbj(f0, SR);

function measure(x: Float32Array): { bands: number[]; db: (number | null)[] } {
  const m = new BandSnrMeter(SR, 60);
  for (let i = 0; i < x.length; i += SR / 10) m.push(x.subarray(i, Math.min(x.length, i + SR / 10)));
  return { bands: m.bands, db: m.compute(null) };
}

describe('帯域ごとの SNR', () => {
  it('16kHz では 125〜4k の6帯域を出す', () => {
    expect(new BandSnrMeter(SR, 60).bands).toEqual([125, 250, 500, 1000, 2000, 4000]);
  });

  it('低い唸りが大きいと、低い帯域だけが境界を下回る', () => {
    const talk = swayingTalk(60, SR, 1, { rms: 0.05 });
    const hum = new BiquadCascade([lowpass(200), lowpass(200), lowpass(200)]).process(pinkNoise(talk.length, 0.05, 7));
    const x = talk.map((v, i) => v + hum[i]);
    const { bands, db } = measure(x);
    const at = (hz: number) => db[bands.indexOf(hz)]!;
    expect(at(125)).toBeLessThan(BAND_SNR_CALL_DB);
    expect(at(1000)).toBeGreaterThan(BAND_SNR_CALL_DB + 5);
    expect(at(2000)).toBeGreaterThan(BAND_SNR_CALL_DB + 5);
  });

  it('上限で頭打ちにする（暗騒音がほとんど無い帯域で 60dB などと言わない）', () => {
    const { db } = measure(swayingTalk(60, SR, 2));
    for (const v of db) if (v !== null) expect(v).toBeLessThanOrEqual(BAND_SNR_MAX_DB);
  });

  it('マイクの音が届く前の 0 を暗騒音に数えない', () => {
    const talk = swayingTalk(20, SR, 1, { rms: 0.05 });
    const noise = pinkNoise(talk.length, 0.05, 7);
    const x = talk.map((v, i) => v + noise[i]);
    const led = new Float32Array(x.length + Math.round(0.03 * SR));
    led.set(x, led.length - x.length);
    expect(measure(led).db).toEqual(measure(x).db);
  });

  it('声が無ければ値を出さない', () => {
    const { db } = measure(new Float32Array(SR * 10));
    expect(db.every((v) => v === null)).toBe(true);
  });
});
