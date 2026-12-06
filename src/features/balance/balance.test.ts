import { describe, expect, it } from 'vitest';
import {
  BalanceMeter, CALL_DB, CALLABLE_BANDS_HZ, CAPTURE_SPEECH_SEC,
  bandsFor, shapeDiff, standardOctaveDb,
} from './balance.ts';
import { BiquadCascade, type Biquad } from '../../lib/dsp/biquad.ts';
import { silence, swayingTalk } from '../../test-support/signals.ts';

const SR = 16000;

/** RBJ の山型（peaking）フィルタ。客席の色付けの代わり */
function peaking(f0: number, gainDb: number, q = 1): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * f0) / SR;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0, b1: (-2 * Math.cos(w)) / a0, b2: (1 - alpha * A) / a0,
    a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha / A) / a0,
  };
}

function feed(m: BalanceMeter, x: Float32Array): void {
  for (let i = 0; i + SR / 10 <= x.length; i += SR / 10) m.push(x.subarray(i, i + SR / 10));
}

/** 声30秒が確実に取れる長さの話し声（間を含む） */
const talk = (seed: number, opts: { gain?: number } = {}) =>
  swayingTalk(CAPTURE_SPEECH_SEC * 2, SR, seed, opts);

function measure(stage: Float32Array, seat: Float32Array) {
  const m = new BalanceMeter(SR);
  m.beginReference();
  feed(m, stage);
  m.beginSeat();
  feed(m, seat);
  return m.state;
}

const at = (s: ReturnType<typeof measure>, hz: number): number => s.seatVsReference![s.bands.indexOf(hz)];

describe('バンドと形', () => {
  it('ナイキストを超えるバンドは出さない（16kHz では 8k 帯が無い）', () => {
    expect(bandsFor(16000)).not.toContain(8000);
    expect(bandsFor(48000)).toContain(8000);
  });

  it('判定に使うのは 250〜4k 帯だけ（125 帯と 8k 帯は話し方で動きやすい）', () => {
    expect([...CALLABLE_BANDS_HZ]).toEqual([250, 500, 1000, 2000, 4000]);
  });

  it('形の差は全体の大きさの違いを消す', () => {
    const a = [50, 60, 55, 48, 40];
    expect(shapeDiff(a.map((v) => v - 10), a)).toEqual([0, 0, 0, 0, 0]);
  });

  it('1つの帯域だけ違うとき、他の帯域を反対向きにずらさない（中央値で揃える）', () => {
    const a = [50, 60, 55, 48, 40];
    const b = [...a];
    b[1] += 9;
    const d = shapeDiff(b, a);
    expect(d[1]).toBeCloseTo(9, 5);
    for (const i of [0, 2, 3, 4]) expect(d[i]).toBeCloseTo(0, 5);
  });

  it('標準的な話し声は中低音（500 帯）が高音（4k 帯）より強い', () => {
    expect(standardOctaveDb(500) - standardOctaveDb(4000)).toBeGreaterThan(10);
  });
});

describe('BalanceMeter', () => {
  it('取り込みは声の秒数で数え、無音の間は減らない', () => {
    const m = new BalanceMeter(SR);
    feed(m, talk(1).subarray(0, SR * 5));   // 閾値の履歴を作る
    m.beginReference();
    const before = m.state.remainingSec;
    feed(m, silence(5, SR));
    expect(m.state.remainingSec).toBeCloseTo(before, 5);
    expect(m.state.capturing).toBe('reference');
  });

  it('声30秒ぶんで基準が取れ、取り込みが終わる', () => {
    const m = new BalanceMeter(SR);
    m.beginReference();
    feed(m, talk(2));
    expect(m.state.capturing).toBeNull();
    expect(m.state.referenceDb).not.toBeNull();
  });

  it('同じ鳴り方なら、判定に使う帯域の差は下限に届かない', () => {
    const s = measure(talk(3), talk(4));
    for (const hz of CALLABLE_BANDS_HZ) expect(Math.abs(at(s, hz)), `${hz}`).toBeLessThan(CALL_DB);
  });

  it('客席が全体に小さくても（遠い）、形が同じなら差は出ない', () => {
    const s = measure(talk(5), talk(6, { gain: 0.3 }));
    for (const hz of CALLABLE_BANDS_HZ) expect(Math.abs(at(s, hz)), `${hz}`).toBeLessThan(CALL_DB);
  });

  it('客席だけ 1kHz を持ち上げると、1k 帯が下限を超えて正の向きに出る', () => {
    const seat = new BiquadCascade([peaking(1000, 9)]).process(talk(8));
    const s = measure(talk(7), seat);
    expect(at(s, 1000)).toBeGreaterThan(CALL_DB);
    for (const hz of [250, 4000]) expect(Math.abs(at(s, hz)), `${hz}`).toBeLessThan(CALL_DB);
  });

  it('中断で作り直しても、取った基準を引き継げる', () => {
    const m = new BalanceMeter(SR);
    m.beginReference();
    feed(m, talk(9));
    const ref = m.state.referenceDb;
    const next = new BalanceMeter(SR);
    next.adopt({ referenceDb: ref, seatDb: null });
    expect(next.state.referenceDb).toEqual(ref);
    // サンプルレートが変わってバンドの並びが違うものは引き継がない
    const other = new BalanceMeter(48000);
    other.adopt({ referenceDb: ref, seatDb: null });
    expect(other.state.referenceDb).toBeNull();
  });
});
