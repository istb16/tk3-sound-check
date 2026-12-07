import { describe, expect, it } from 'vitest';
import { DynamicsMeter, MIN_SECTION_SEC, MAX_SECTIONS } from './dynamics.ts';
import { sine, swayingTalk } from '../../test-support/signals.ts';

const SR = 16000;

function feed(m: DynamicsMeter, x: Float32Array): void {
  for (let i = 0; i < x.length; i += SR / 10) m.push(x.subarray(i, Math.min(x.length, i + SR / 10)));
}

const talk = (sec: number, seed: number, opts: { gain?: number; sdDb?: number } = {}) => swayingTalk(sec, SR, seed, opts);

describe('ダイナミクスチェック — 区間', () => {
  it('声が足りない間は数値を出さない', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(20, 1));
    const s = m.state.sections[0];
    expect(s.ready).toBe(false);
    expect(s.speechSec).toBeGreaterThan(5);
    expect(s.speechSec).toBeLessThan(MIN_SECTION_SEC);
  });

  it('区切ると次の区間が始まり、区間どうしの大きさの差が出る（絶対値ではなく差で読む）', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(MIN_SECTION_SEC * 1.4, 1));
    m.split();
    feed(m, talk(MIN_SECTION_SEC * 1.4, 2, { gain: Math.pow(10, -6 / 20) }));
    const [a, b] = m.state.sections;
    expect(a.ready && b.ready).toBe(true);
    expect(b.medianLufs! - a.medianLufs!).toBeGreaterThan(-7);
    expect(b.medianLufs! - a.medianLufs!).toBeLessThan(-5);
  });

  it('文ごとの揺れが大きい話し方ほど LRA が大きい', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(MIN_SECTION_SEC * 1.4, 3, { sdDb: 1 }));
    m.split();
    feed(m, talk(MIN_SECTION_SEC * 1.4, 4, { sdDb: 4 }));
    const [a, b] = m.state.sections;
    expect(b.lra!).toBeGreaterThan(a.lra! + 2);
  });

  it('一定の音では揺れも山もほぼ 0、ピークは正弦波の波高率（+3dB 前後）', () => {
    const m = new DynamicsMeter(SR);
    feed(m, sine(1000, MIN_SECTION_SEC + 5, 0.1, SR));
    const s = m.state.sections[0];
    expect(s.ready).toBe(true);
    expect(s.lra!).toBeLessThan(0.2);
    expect(s.swell!).toBeLessThan(0.2);
    // 1kHz の K特性は +0.7dB 弱、-0.691 の補正と合わせてラウドネスは RMS より約 0dB。波高率は 3dB
    expect(s.peakAbove!).toBeGreaterThan(2);
    expect(s.peakAbove!).toBeLessThan(4);
  });

  it('閾値の目安は上側 30% のほうが上側 10% より低い位置', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(MIN_SECTION_SEC * 1.4, 5));
    const th = m.state.sections[0].thresholdAbove!;
    expect(th[0]).toBeLessThan(th[1]);
  });

  it('過去の位置で区切ると、その後の声が次の区間に移る（話者の交代に後から気づいたとき）', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(MIN_SECTION_SEC * 1.4, 1));
    const at = m.blockCount;
    feed(m, talk(MIN_SECTION_SEC * 1.4, 2, { gain: Math.pow(10, -6 / 20) }));
    // 6dB 小さい声の途中まで来てから、替わったところ（at）まで戻って区切る
    m.splitAt(at);
    const [a, b] = m.state.sections;
    expect(m.state.sections.length).toBe(2);
    expect(a.ready && b.ready).toBe(true);
    expect(b.medianLufs! - a.medianLufs!).toBeGreaterThan(-7);
    expect(b.medianLufs! - a.medianLufs!).toBeLessThan(-5);
    // その後の声は次の区間に入り続ける
    const before = m.state.sections[1].speechSec;
    feed(m, talk(5, 3));
    expect(m.state.sections[1].speechSec).toBeGreaterThan(before);
  });

  it('戻る位置が区間の頭より前なら区間を増やさない', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(MIN_SECTION_SEC * 1.4, 1));
    m.split();
    feed(m, talk(MIN_SECTION_SEC * 1.4, 2));
    m.splitAt(0);
    const st = m.state.sections;
    expect(st.length).toBe(2);
    expect(st[1].ready).toBe(true);
  });

  it('声の無いうちに区切り直しても区間は増えない', () => {
    const m = new DynamicsMeter(SR);
    m.split();
    m.split();
    expect(m.state.sections).toHaveLength(1);
  });

  it(`区間は ${MAX_SECTIONS} 個まで。古いほうから捨てる`, () => {
    const m = new DynamicsMeter(SR);
    for (let i = 0; i < MAX_SECTIONS + 2; i++) { feed(m, talk(4, 10 + i)); m.split(); }
    const ns = m.state.sections.map((s) => s.n);
    expect(ns).toHaveLength(MAX_SECTIONS);
    expect(ns[ns.length - 1]).toBe(MAX_SECTIONS + 3);
  });

  it('中断からの再開では区間を持ち越す', () => {
    const m = new DynamicsMeter(SR);
    feed(m, talk(10, 1));
    const before = m.state.sections[0].speechSec;
    m.resume();
    feed(m, talk(10, 2));
    expect(m.state.sections[0].speechSec).toBeGreaterThan(before);
  });
});
