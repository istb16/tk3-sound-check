import { describe, expect, it } from 'vitest';
import {
  VolumeMeter, barRatio,
  FLOOR_DB, FRAME_MS, ACTIVE_WINDOW_SEC, ACTIVE_MAX_SPAN_SEC, CLIP_WINDOW_SEC,
  NEAR_CLIP_WARN_SEC, SHAPE_DISTANCE_DB, COARSE_BAND_DB,
  segmentSpreadDb, TREND_POINTS, trendBaseline, trendComparable, type MeterState,
  p56ThresholdDb,
} from './level.ts';
import { addImpulses, pinkNoise, silence, sine, swayingTalk } from '../../test-support/signals.ts';
import { atRms, loadCorpusFile } from '../../test-support/corpus.ts';

const SR = 48000;

describe('VolumeMeter — フレーム化', () => {
  it('1フレーム分たまるまで更新しない', () => {
    const meter = new VolumeMeter(SR);
    const frameSize = (SR * FRAME_MS) / 1000;

    expect(meter.push(sine(1000, 0.05, 0.5))).toBe(false);
    expect(meter.state.frames).toBe(0);

    expect(meter.push(new Float32Array(frameSize / 2))).toBe(true);
    expect(meter.state.frames).toBe(1);
  });

  it('チャンク境界がフレーム境界と揃っていなくても数が合う', () => {
    const meter = new VolumeMeter(SR);
    const total = sine(1000, 1, 0.5);
    for (let i = 0; i < total.length; i += 1000) {
      meter.push(total.subarray(i, Math.min(i + 1000, total.length)));
    }
    expect(meter.state.frames).toBe(1000 / FRAME_MS);
  });

  it('無音では下限を返す（-Infinity を画面に出さない）', () => {
    const meter = new VolumeMeter(SR);
    meter.push(silence(0.5));
    expect(meter.state.instantDb).toBe(FLOOR_DB);
    expect(meter.state.leqDb).toBe(FLOOR_DB);
  });
});

describe('VolumeMeter — レベル', () => {
  it('1kHz 正弦波の Leq が実効値と一致する（A特性の利得0の周波数）', () => {
    const meter = new VolumeMeter(SR);
    const input = sine(1000, 2, 0.5);
    meter.push(input);
    // 振幅0.5の正弦波の実効値は 0.3536 → -9.03dBFS
    expect(meter.state.leqDb).toBeCloseTo(-9.03, 1);
  });

  it('Leq はdBの平均ではなくパワーの平均（大きいほうに引かれる）', () => {
    // 両方ともゲートを通る幅（6dB差）に収める。ゲートが片方を落としてしまうと、
    // パワー平均かどうかを見ていることにならない
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.5));    // -9.03dB
    meter.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.25));   // -15.05dB

    const leq = meter.state.leqDb;
    // dBの単純平均なら -12.0dB。パワー平均は大きいほうに引かれて -11.0dB 付近
    expect(leq).toBeGreaterThan(-11.6);
    expect(leq).toBeLessThan(-10.5);
  });

  it('小さすぎる音は平均に入れない（間の多い素材で数値が下がらない）', () => {
    // これがこの機能の中心である。会場で鳴っているのは人の声で、間が空く。
    // 間を平均に入れると、フェーダーに触れていなくても喋りの密度で数値が動く
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.5));    // -9.03dB
    meter.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.05));   // -29.0dB（間の相当）

    // 全フレームの平均なら -12dB 付近まで下がる。有音だけなら大きいほうのまま
    expect(meter.state.leqDb).toBeCloseTo(-9.03, 1);
  });

  it('窓が埋まるまで leqReady は false', () => {
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, ACTIVE_WINDOW_SEC - 1, 0.5));
    expect(meter.state.activeReady).toBe(false);

    meter.push(sine(1000, 1, 0.5));
    expect(meter.state.activeReady).toBe(true);
  });

});

describe('VolumeMeter — ピークホールド', () => {
  it('RMSではなくサンプルピークを返す', () => {
    // 振幅0.5の正弦波: ピークは -6.02dBFS、実効値は -9.03dBFS。
    // 「RMSでは見えない波高を示す」ためにあるので、RMSを返していては役に立たない
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, 0.5, 0.5));
    expect(meter.state.peakHoldDb).toBeCloseTo(-6.02, 1);
  });

  it('A特性で落ちる低域でも入力段の振幅を示す', () => {
    // 60Hz はA特性で約27dB落ちる。重み付け後のRMSで見ていると、入力段が
    // 振り切っている波形が -30dBFS と表示されて、頭が空いているように読める
    const meter = new VolumeMeter(SR);
    meter.push(sine(60, 0.5, 0.999));
    expect(meter.state.peakHoldDb).toBeGreaterThan(-0.2);
  });

  it('直近1秒だけを保持する', () => {
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, 0.2, 0.5));
    const afterLoud = meter.state.peakHoldDb;

    meter.push(sine(1000, 0.5, 0.01));
    // まだ1秒たっていないので大きいほうを保持している
    expect(meter.state.peakHoldDb).toBeCloseTo(afterLoud, 5);

    meter.push(sine(1000, 1.0, 0.01));
    expect(meter.state.peakHoldDb).toBeCloseTo(-40, 1);
  });
});

describe('VolumeMeter — 重み付け無し(Z特性)のLeq', () => {
  it('全帯域が一律に動いたときはA特性の差と一致する', () => {
    const before = new VolumeMeter(SR);
    before.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 7));
    const after = new VolumeMeter(SR);
    const loud = pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 7);
    for (let i = 0; i < loud.length; i++) loud[i] *= 2; // +6.02dB

    after.push(loud);
    const diffA = after.state.leqDb  - before.state.leqDb;
    const diffZ = after.state.leqZDb - before.state.leqZDb;
    expect(diffA).toBeCloseTo(6.02, 1);
    expect(diffZ).toBeCloseTo(6.02, 1);
  });

  it('低域だけを動かすと差が食い違う（A特性は小さく見せる）', () => {
    // 「同じ端末・同じ場所なら差は正しい」が成り立つのは全帯域が一律に
    // 動いたときだけである。サブのフェーダーを上げた形を作って確かめる
    const base = pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 11);
    const boosted = Float32Array.from(base);
    // 60Hz の成分だけを足す。A特性では約27dB落ちるが、入力には確かに入っている
    const tone = sine(60, ACTIVE_WINDOW_SEC, 0.05, SR);
    for (let i = 0; i < boosted.length; i++) boosted[i] += tone[i];

    const before = new VolumeMeter(SR); before.push(base);
    const after  = new VolumeMeter(SR); after.push(boosted);
    const diffA = after.state.leqDb  - before.state.leqDb;
    const diffZ = after.state.leqZDb - before.state.leqZDb;

    expect(diffZ).toBeGreaterThan(diffA + 1);
  });
});

describe('VolumeMeter — 音割れ', () => {
  /** 前後を無音で挟んだクリップの塊を1つ作る */
  function burst(clipSamples: number): Float32Array {
    const out = new Float32Array(clipSamples + 200);
    for (let i = 0; i < clipSamples; i++) out[100 + i] = 0.99;
    return out;
  }

  /** amplitude 倍に振り切らせた正弦波（実機の過大入力に近い形） */
  function overdriven(freqHz: number, seconds: number, drive: number): Float32Array {
    const raw = sine(freqHz, seconds, drive);
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = Math.max(-1, Math.min(1, raw[i]));
    return out;
  }

  it('単発のクリップは1フレーム分の時間として出る', () => {
    const meter = new VolumeMeter(SR);
    meter.push(burst(50));
    meter.push(silence(0.5));
    expect(meter.state.clipSeconds).toBeCloseTo(FRAME_MS / 1000, 6);
  });

  it('割れっぱなしなら窓いっぱいの時間になる', () => {
    // 「回数」で数えると、クリップした波形は半周期ごとに閾値を下回るため
    // 1kHz を3dB突っ込んだだけで10秒間に20000回になってしまう。
    // 時間で持てば「10秒のうち10秒」と素直に出る。
    const meter = new VolumeMeter(SR);
    meter.push(overdriven(1000, CLIP_WINDOW_SEC, 1.41));
    expect(meter.state.clipSeconds).toBeCloseTo(CLIP_WINDOW_SEC, 1);
  });

  it('割れている時間が長いほど大きい値になる', () => {
    const light = new VolumeMeter(SR);
    light.push(overdriven(1000, 1, 1.41));
    light.push(silence(4));

    const heavy = new VolumeMeter(SR);
    heavy.push(overdriven(1000, 5, 1.41));

    expect(heavy.state.clipSeconds).toBeGreaterThan(light.state.clipSeconds);
    expect(light.state.clipSeconds).toBeCloseTo(1, 1);
    expect(heavy.state.clipSeconds).toBeCloseTo(5, 1);
  });

  it('チャンクをまたいだクリップを二重に数えない', () => {
    const meter = new VolumeMeter(SR);
    const frameSize = (SR * FRAME_MS) / 1000;
    const half = new Float32Array(frameSize / 2).fill(0.99);
    meter.push(half);
    meter.push(half);
    meter.push(silence(0.5));
    expect(meter.state.clipSeconds).toBeCloseTo(FRAME_MS / 1000, 6);
  });

  it('窓を過ぎると自動的に消える（直したことが伝わる）', () => {
    const meter = new VolumeMeter(SR);
    meter.push(burst(50));
    meter.push(silence(1));
    expect(meter.state.clipSeconds).toBeGreaterThan(0);

    meter.push(silence(CLIP_WINDOW_SEC));
    expect(meter.state.clipSeconds).toBe(0);
  });

  it('割れる手前の「限界に近い」を別に数える', () => {
    // -3dBFS を超えるが 0.98 には届かない。飽和で差が縮み始める領域で、
    // clipSeconds は 0 のままなので、これが無いと警告が何も出ない
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, 5, 0.9));
    expect(meter.state.clipSeconds).toBe(0);
    expect(meter.state.nearClipSeconds).toBeCloseTo(5, 1);
    expect(meter.state.nearClipSeconds).toBeGreaterThanOrEqual(NEAR_CLIP_WARN_SEC);
  });

  it('十分に低いレベルでは限界に近いと言わない', () => {
    const meter = new VolumeMeter(SR);
    meter.push(sine(1000, 5, 0.3));
    expect(meter.state.nearClipSeconds).toBe(0);
  });

  it('A特性の重み付け前の値でクリップを見る', () => {
    // 60Hz はA特性で約27dB落ちる（-30dB になるのは50Hz）が、入力段では割れている。
    // 重み付け後の波形で判定していたら見逃す。
    const meter = new VolumeMeter(SR);
    meter.push(sine(60, 0.3, 1.0));
    expect(meter.state.clipSeconds).toBeGreaterThan(0);
  });
});

describe('VolumeMeter — 窓が埋まるまで', () => {
  it('残り時間が減っていき、埋まるとゼロになる', () => {
    const meter = new VolumeMeter(SR);
    expect(meter.state.activeRemainingSec).toBe(ACTIVE_WINDOW_SEC);

    meter.push(sine(1000, 4, 0.5));
    expect(meter.state.activeRemainingSec).toBeCloseTo(ACTIVE_WINDOW_SEC - 4, 5);

    meter.push(sine(1000, ACTIVE_WINDOW_SEC, 0.5));
    expect(meter.state.activeRemainingSec).toBe(0);
    expect(meter.state.activeReady).toBe(true);
  });
});

describe('VolumeMeter — 収束（フェーダーを動かした直後）', () => {
  /** 定常のピンクノイズを seconds 秒ぶん、gain 倍で流す */
  function feed(meter: VolumeMeter, seconds: number, gain: number, seed: number): void {
    const sig = pinkNoise(Math.round(SR * seconds), 0.05, seed);
    if (gain !== 1) for (let i = 0; i < sig.length; i++) sig[i] *= gain;
    meter.push(sig);
  }

  it('レベルが変わっていなければ収束済みとして扱う', () => {
    const meter = new VolumeMeter(SR);
    feed(meter, ACTIVE_WINDOW_SEC + 5, 1, 3);
    expect(meter.state.stepDb).toBe(0);
    expect(meter.state.settlingRemainingSec).toBe(0);
  });

  it('2回続けて動かしても残り秒数は巻き戻らない', () => {
    // 「最も margin の大きい段差」を選んでいた頃は、古くて大きいほうが勝つので
    // カウントダウンが 0.2秒 まで進んだ直後に 3.1秒 へ跳ね上がっていた。
    // 操作の可否をカウントダウンで見て決める相手に、操作していないのに増える
    // 数字は渡せない。増えてよいのは新しい操作をした瞬間だけである。
    const meter = new VolumeMeter(SR);
    feed(meter, ACTIVE_WINDOW_SEC, 1, 3);        // 窓を埋める
    feed(meter, 3, 2, 4);                     // +6.02dB
    feed(meter, 0.1, 1.585, 5);               // 3秒後に -2dB（ここだけ増えてよい）

    // 2回目の操作は、新しい側が 0.2秒 に満たない間は位置を決められない
    // （分割点は窓の両端に置けない）。検出できるようになるまで待ってから見る
    for (let i = 0; i < 5; i++) feed(meter, 0.1, 1.585, 50 + i);

    let prev = meter.state.settlingRemainingSec;
    for (let i = 0; i < 120; i++) {           // 以後12秒、0.1秒ずつ進める
      feed(meter, 0.1, 1.585, 100 + i);
      const now = meter.state.settlingRemainingSec;
      // 1フレーム(0.1秒)の揺れは素材のばらつきで分割点が隣に動くもの。
      // 直したのは 0.2秒 → 3.1秒 のような、操作していないのに数秒戻る動きである
      expect(now, `${i / 10}秒後に ${prev} から ${now} へ巻き戻った`)
        .toBeLessThanOrEqual(prev + FRAME_MS / 1000 + 1e-9);
      prev = now;
    }
    expect(prev).toBe(0);                     // 最後は収束している
  });

  it('3dB の山なら、上げて戻す操作でも収束前に確定した顔にしない', () => {
    // 上げてから戻すと窓は3レベルの混合になり、山が中ほどにある間は
    // どの単一分割でも前後がどちらも混合になる。宣言した分解能(1.5dB)と
    // 同じ大きさの山は捕まえられないが、3dB あれば捕まえられる——
    // ここが「捕まえられる」と言える下限なので固定する。
    const meter = new VolumeMeter(SR);
    feed(meter, ACTIVE_WINDOW_SEC, 1, 3);
    feed(meter, 5, 1.413, 4);                 // +3.0dB を5秒
    feed(meter, 1, 1, 5);                     // 元に戻す

    // 山が窓から完全に出るまで（残り9秒）ずっと「収束中」であること
    for (let i = 0; i < 85; i++) {
      expect(meter.state.settlingRemainingSec, `${i / 10}秒後に収束済みと答えた`)
        .toBeGreaterThan(0);
      feed(meter, 0.1, 1, 200 + i);
    }
  });

  it('段差の大きさと、確定までの残り秒数を返す', () => {
    const meter = new VolumeMeter(SR);
    feed(meter, ACTIVE_WINDOW_SEC, 1, 3);        // 窓を埋める
    feed(meter, 3, 2, 4);                     // +6.02dB にして3秒

    const s = meter.state;
    expect(s.stepDb).toBeCloseTo(6.02, 0);
    // 窓10秒のうち7秒がまだ操作前。それが出ていくまで数値は動き続ける
    expect(s.settlingRemainingSec).toBeCloseTo(7, 1);
  });

  it('表示される差は、収束するまで真の変化より小さい', () => {
    const meter = new VolumeMeter(SR);
    feed(meter, ACTIVE_WINDOW_SEC, 1, 3);
    const reference = meter.state.leqDb;

    feed(meter, 5, 2, 4);
    // 移動窓の必然。10log10((5+4*5)/10) = 3.98dB —— 真値 6.02dB ではない
    expect(meter.state.leqDb - reference).toBeCloseTo(3.98, 0);
    expect(meter.state.settlingRemainingSec).toBeGreaterThan(0);

    feed(meter, 5, 2, 5);
    expect(meter.state.leqDb - reference).toBeCloseTo(6.02, 0);
    expect(meter.state.settlingRemainingSec).toBe(0);
  });

  it('小さな段差でも操作の0.5秒後には収束中になる', () => {
    // ここが遅れると、操作直後のいちばん危険な数百ミリ秒のあいだ、確定色つきの
    // 小さすぎる数値（+2dB 動かして +0.2dB）がそのまま読まれる
    const base = pinkNoise(Math.round(SR * (ACTIVE_WINDOW_SEC + 1)), 0.05, 31);
    const meter = new VolumeMeter(SR);
    meter.push(base.subarray(0, SR * ACTIVE_WINDOW_SEC));

    const g = Math.pow(10, 2 / 20); // +2dB
    const after = base.slice(SR * ACTIVE_WINDOW_SEC, Math.round(SR * (ACTIVE_WINDOW_SEC + 0.5)));
    for (let i = 0; i < after.length; i++) after[i] *= g;
    meter.push(after);

    expect(meter.state.settlingRemainingSec).toBeGreaterThan(0);
  });

  it('残り秒数は操作の直後から動く（止まって見えない）', () => {
    // 分割点が探索範囲の端に張り付くと、カウントダウンが数秒間固まる。
    // 主役の位置で動かない数字は「壊れた」と読まれる
    const base = pinkNoise(Math.round(SR * (ACTIVE_WINDOW_SEC + 6)), 0.05, 32);
    const meter = new VolumeMeter(SR);
    meter.push(base.subarray(0, SR * ACTIVE_WINDOW_SEC));

    const g = 2; // +6.02dB
    const after = base.slice(SR * ACTIVE_WINDOW_SEC);
    for (let i = 0; i < after.length; i++) after[i] *= g;

    const at = (sec: number): number => {
      const from = Math.round(SR * sec);
      meter.push(after.subarray(from - Math.round(SR * 0.5), from));
      return meter.state.settlingRemainingSec;
    };
    const half = at(0.5), two = at(2), five = at(5);

    expect(half).toBeGreaterThan(9);   // 窓のほぼ全部がまだ操作前
    expect(two).toBeLessThan(half);
    expect(five).toBeLessThan(two);
  });

  it('窓が埋まる前は段差を言わない（全体が収束前なので）', () => {
    const meter = new VolumeMeter(SR);
    feed(meter, 3, 1, 3);
    feed(meter, 3, 4, 4);
    expect(meter.state.activeReady).toBe(false);
    expect(meter.state.settlingRemainingSec).toBe(0);
  });
});

describe('VolumeMeter — 基準の測定', () => {
  it('押した時点から先の10秒で測る（遡らない）', () => {
    // 開始してから客席へ歩き、着席直後に基準を取る形。遡って測ると歩行中の音が
    // 基準の半分を占め、**フェーダーに触れていないのに差が出続ける**——しかも
    // 窓が入れ替わったあとは収束中の断りも消えるので、確定した数値の顔で出る
    const material = pinkNoise(SR * 30, 0.05, 41);
    const sig = Float32Array.from(material);
    for (let i = 0; i < SR * 5; i++) sig[i] *= 0.5; // 最初の5秒だけ -6dB（歩行中）

    const meter = new VolumeMeter(SR);
    meter.push(sig.subarray(0, SR * ACTIVE_WINDOW_SEC)); // 窓の半分が歩行中の音
    expect(meter.state.activeReady).toBe(true);
    const backward = meter.state.leqDb; // 遡る10秒＝旧実装が基準にしていた値

    meter.beginReference();
    meter.push(sig.subarray(SR * ACTIVE_WINDOW_SEC, SR * (ACTIVE_WINDOW_SEC * 2)));
    const ref = meter.state.referenceResult?.db ?? null;
    expect(ref).not.toBeNull();

    // 遡る窓は歩行中の音に引かれて2dB近く低い。そこを基準にすると、その差が
    // そのまま「フェーダーを上げた」に見える
    expect(ref! - backward).toBeGreaterThan(1.5);

    // 以後レベルは変わらない。触っていないのだから差はゼロであるべき
    meter.push(sig.subarray(SR * (ACTIVE_WINDOW_SEC * 2), SR * (ACTIVE_WINDOW_SEC * 3)));
    expect(meter.state.leqDb - ref!).toBeCloseTo(0, 0);
  });

  it('測っている間は残り秒数を返し、揃うまで基準を出さない', () => {
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    expect(meter.state.referenceCapturing).toBe(true);
    expect(meter.state.referenceRemainingSec).toBe(ACTIVE_WINDOW_SEC);

    meter.push(pinkNoise(SR * 4, 0.05, 42));
    expect(meter.state.referenceResult?.db ?? null).toBeNull();
    expect(meter.state.referenceRemainingSec).toBeCloseTo(ACTIVE_WINDOW_SEC - 4, 5);

    meter.push(pinkNoise(SR * (ACTIVE_WINDOW_SEC - 4), 0.05, 43));
    expect(meter.state.referenceCapturing).toBe(false);
    expect(meter.state.referenceRemainingSec).toBe(0);
    expect(meter.state.referenceResult?.db ?? null).not.toBeNull();
  });

  it('測っている間にレベルが変わったら申告する', () => {
    // 遡らないだけでは足りない。測定中に変われば同じ混合が起きるが、窓が
    // 入れ替われば収束中の断りは消えるので、確定した数値の顔で出てしまう
    const material = pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 46);
    const sig = Float32Array.from(material);
    for (let i = SR * 3; i < sig.length; i++) sig[i] *= 2; // 押した3秒後に +6.02dB

    const meter = new VolumeMeter(SR);
    meter.beginReference();
    meter.push(sig);

    expect(meter.state.referenceResult?.db ?? null).not.toBeNull();
    expect(meter.state.referenceResult?.unsettled).toBe(true);
  });

  it('レベルが変わらなければ申告しない', () => {
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    meter.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 47));

    expect(meter.state.referenceResult?.db ?? null).not.toBeNull();
    expect(meter.state.referenceResult?.unsettled).toBe(false);
  });

  it('clearReference は測定中でも捨てる', () => {
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    meter.push(pinkNoise(SR * 4, 0.05, 44));
    meter.clearReference();
    expect(meter.state.referenceCapturing).toBe(false);
    expect(meter.state.referenceResult?.db ?? null).toBeNull();

    meter.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 45));
    expect(meter.state.referenceResult?.db ?? null).toBeNull(); // 中止したので勝手に揃わない
  });
});

describe('VolumeMeter — 声で数える窓', () => {
  /**
   * 話し声を模した素材。発話は大きく、間には暗騒音だけが残る。
   *
   * **間をデジタルの無音にしない。** 完全な無音だとパワー平均が間をほとんど無視
   * するので、ゲートが無くても症状が出ない素材になってしまう。
   */
  function talk(
    meter: VolumeMeter, burstSec: number, gapSec: number, rounds: number,
    gain = 1, seed = 200,
  ): void {
    for (let i = 0; i < rounds; i++) {
      if (burstSec > 0) meter.push(pinkNoise(Math.round(SR * burstSec), 0.05 * gain, seed + i));
      if (gapSec > 0) meter.push(pinkNoise(Math.round(SR * gapSec), 0.002 * gain, seed + 500 + i));
    }
  }

  it('間は窓を進めない（残りは声の秒数で減る）', () => {
    const meter = new VolumeMeter(SR);
    talk(meter, 2, 0, 1);                       // 声2秒
    const afterSpeech = meter.state.activeRemainingSec;
    expect(afterSpeech).toBeCloseTo(ACTIVE_WINDOW_SEC - 2, 1);

    talk(meter, 0, 5, 1);                       // 間5秒。壁時計は進むが声は増えない
    expect(meter.state.activeRemainingSec).toBeCloseTo(afterSpeech, 1);
  });

  it('喋りの密度が変わっても基準からの差は動かない', () => {
    // **この機能の中心。** フェーダーには触れていないので真値は 0dB。
    // 全フレームを平均する実装では、間の多い区間で数dB下がって見える
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    talk(meter, 1.0, 0.3, 14);                  // 密に喋る区間で基準を取る
    expect(meter.state.referenceResult).not.toBeNull();

    talk(meter, 1.0, 2.0, 12);                  // 間の多い区間へ移る
    expect(meter.state.diffDb).not.toBeNull();
    expect(meter.state.diffDb!).toBeCloseTo(0, 0);
  });

  it('基準も実時間で遡れる範囲を超えない（疎な会場では揃わない）', () => {
    // 比較側と同じ上限をかける。これが無いと、喋りが疎な会場で100枚たまるまでに
    // 何分もかかり、**その間に会場が何度変わっても一本の基準として焼き付く**。
    // 揃わないことは残り秒数が進まない形で画面に出るので、黙って数分の平均を
    // 基準にするよりよい
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    talk(meter, 1.0, 3.0, 30);  // 有音率 25%（上限 30秒に 10秒ぶんが入らない）

    expect(meter.state.referenceResult).toBeNull();
    expect(meter.state.referenceCapturing).toBe(true);
    expect(meter.state.referenceRemainingSec).toBeGreaterThan(0);
  });

  it('十分に喋っていれば基準は揃う', () => {
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    talk(meter, 1.0, 0.5, 16);  // 有音率 67%

    expect(meter.state.referenceResult).not.toBeNull();
  });

  it('声が途切れたら、十分な声で測れた最後の値を経過秒つきで保持する', () => {
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    talk(meter, 1.0, 0.3, 14);
    talk(meter, 1.0, 0.3, 6);
    const live = meter.state.diffDb;
    expect(live).not.toBeNull();

    // 声が止まる。窓は実時間の上限で痩せていき、やがて満たされなくなる
    talk(meter, 0, ACTIVE_MAX_SPAN_SEC + 2, 1);
    const s = meter.state;
    expect(s.diffDb).toBeNull();
    expect(s.blockedBy).toBe('not-enough-speech');
    expect(s.held).not.toBeNull();
    // 保持しているのは「声が消えた瞬間の値」ではなく「十分な声があった最後の値」
    expect(s.held!.diffDb).toBeCloseTo(live!, 1);
    expect(s.held!.ageSec).toBeGreaterThan(0);
  });

  it('保持中にレベルが段差ぶん動いたら、保持した値を捨てる', () => {
    // 経過秒は「古い」ことは伝えるが「あなたがさっき動かした分は入っていない」
    // ことは伝えない。動いたと分かった時点で捨てる
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    talk(meter, 1.0, 0.3, 14);
    talk(meter, 1.0, 0.3, 6);
    expect(meter.state.diffDb).not.toBeNull();

    talk(meter, 0, ACTIVE_MAX_SPAN_SEC + 2, 1);
    expect(meter.state.held).not.toBeNull();

    // 声が戻るが、レベルが +6dB 動いている
    talk(meter, 1.0, 0.3, 3, 2, 900);
    expect(meter.state.held).toBeNull();
  });
});

describe('VolumeMeter — 基準と違う音', () => {
  /** 拍手。突出はするが持続しない打撃音を並べたもの */
  function applause(seconds: number, amplitude: number, seed: number): Float32Array {
    const times: number[] = [];
    for (let t = 0; t < seconds; t += 0.025) times.push(t);
    return addImpulses(new Float32Array(Math.round(SR * seconds)), SR, times, amplitude, seed);
  }

  /**
   * 基準を実音声で取った解析器。素材が無ければ null。
   *
   * **合成信号では代用できない。** ピンクノイズを基準にすると、拍手もホワイトノイズも
   * 距離 4.5dB 付近に並んでしまう——広帯域の雑音どうしはオクターブの形が似ており、
   * しきい値を跨がない。実音声の形（中域に山があり高域が急に落ちる）から測って
   * はじめて、拍手は 10dB 離れる。判定が意味を持つのは実音声を基準にしたときである。
   */
  async function meterWithSpeechReference(): Promise<VolumeMeter | null> {
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    for (let i = 1; i <= 12; i++) {
      const name = `cmu-arctic-files-awb-${String(i).padStart(4, '0')}.wav`;
      const speech = await loadCorpusFile(name, SR);
      if (speech === null) return null;
      meter.push(atRms(speech, 0.05));
      if (meter.state.referenceResult !== null) return meter;
    }
    return meter.state.referenceResult === null ? null : meter;
  }

  it('拍手を測っている間は数値を出さない', async () => {
    // ゲートは「大きい側」を通すだけなので、拍手は素通りする。有音率は100%になり
    // 「声が足りません」は発火しない。形を見ていないと、拍手を声のつもりで平均して
    // 確定した顔で差を出す——ゲートを入れたぶん、入れる前よりはっきり間違う
    const meter = await meterWithSpeechReference();
    if (meter === null) {
      console.log('[skip] コーパスが無い（npm run fetch-corpus で取得できる）');
      return;
    }
    meter.push(applause(ACTIVE_WINDOW_SEC * 2, 0.3, 62));

    const s = meter.state;
    expect(s.shapeDistanceDb!).toBeGreaterThan(SHAPE_DISTANCE_DB);
    expect(s.diffDb).toBeNull();
    expect(s.blockedBy).toBe('different-sound');
  });

  it('同じ話者のまま続けても黙らない', async () => {
    const meter = await meterWithSpeechReference();
    if (meter === null) {
      console.log('[skip] コーパスが無い（npm run fetch-corpus で取得できる）');
      return;
    }
    for (let i = 13; i <= 16; i++) {
      const name = `cmu-arctic-files-awb-${String(i).padStart(4, '0')}.wav`;
      const speech = await loadCorpusFile(name, SR);
      if (speech === null) return;
      meter.push(atRms(speech, 0.05));
    }
    const s = meter.state;
    expect(s.shapeDistanceDb!).toBeLessThan(SHAPE_DISTANCE_DB);
    expect(s.blockedBy).toBe(null);
  });

  it('同じ音のままフェーダーを動かしても黙らない（形は変わらない）', () => {
    // 形はレベルを落としてから比べるので、フェーダー操作では動かない。
    // ここが崩れると、測りたい操作そのもので画面が黙る
    const meter = new VolumeMeter(SR);
    meter.beginReference();
    meter.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 63));

    meter.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.1, 64)); // +6.02dB
    const s = meter.state;
    expect(s.shapeDistanceDb!).toBeLessThan(SHAPE_DISTANCE_DB);
    expect(s.diffDb).toBeCloseTo(6.02, 0);
  });
});

describe('VolumeMeter — 基準を渡し直す（中断・復元）', () => {
  it('渡した基準からの差を出す。ただし窓が満たされるまでは出さない', () => {
    // 中断からの再開では基準を持ち越すが解析器は作り直す。**基準があっても窓は空**
    // なので、そのまま差を出すと触っていないのに値が出て、声10秒かけて寄っていく
    const first = new VolumeMeter(SR);
    first.beginReference();
    first.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 71));
    const reference = first.state.referenceResult;
    expect(reference).not.toBeNull();

    const resumed = new VolumeMeter(SR);
    resumed.adoptReference(reference);
    resumed.push(pinkNoise(SR * 2, 0.05, 72));
    expect(resumed.state.diffDb).toBeNull();
    expect(resumed.state.blockedBy).toBe('not-enough-speech');

    resumed.push(pinkNoise(SR * ACTIVE_WINDOW_SEC, 0.05, 73));
    expect(resumed.state.diffDb).toBeCloseTo(0, 0);
  });
});

describe('VolumeMeter — 話し声の揺れと誤差幅', () => {
  // 話し声は、フェーダーに触れていなくても文ごとに大きさが揺れる。声10秒ぶんの平均は
  // それを 1/√(文の数) しか縮められないので ±1〜2.5dB 動く。誤差の断りなしに
  // 0.1dB 刻みで出していたのが「変わっていないのに変わったと出る」の正体だった。

  // 2分ぶんの音を何本も流すので、48kHz だと重い（同じブラウザで並列に動く画面の
  // テストが時間切れになった）。判定はサンプルレートによらないので 16kHz で流す
  const SR = 16000;

  /** 0.1秒ずつ流し、基準を押した後の state を集める */
  function run(signal: Float32Array, refAtSec = 30): MeterState[] {
    const meter = new VolumeMeter(SR);
    const chunk = SR / 10;
    const out: MeterState[] = [];
    let began = false;
    for (let i = 0; i + chunk <= signal.length; i += chunk) {
      meter.push(signal.subarray(i, i + chunk));
      if (!began && i / SR >= refAtSec) { meter.beginReference(); began = true; }
      const s = meter.state;
      if (s.diffDb !== null) out.push(s);
    }
    return out;
  }

  it('揺れる声で、フェーダーに触れていなければ「収束中」をほとんど出さない', () => {
    // 段差の判定が固定の 1.5dB だった頃は、話し声の間ほぼずっと「収束中」
    // （画面では「レベルが変わりました」）が出ていた
    const states = run(swayingTalk(120, SR, 11));
    expect(states.length).toBeGreaterThan(300);
    const settling = states.filter((s) => s.settlingRemainingSec > 0).length / states.length;
    expect(settling).toBeLessThan(0.05);
  });

  it('揺れる声で、フェーダーに触れていなければ差は誤差幅の中に収まる', () => {
    const states = run(swayingTalk(120, SR, 12));
    const outside = states.filter((s) => Math.abs(s.diffDb!) > s.diffUncertaintyDb!).length;
    expect(outside / states.length).toBeLessThan(0.05);
    // 揺れる素材では幅が広い——画面は 0.5dB 刻みに落とし、一定の音の案内を出す
    const bands = states.map((s) => s.diffUncertaintyDb!).sort((a, b) => a - b);
    expect(bands[bands.length >> 1]).toBeGreaterThan(COARSE_BAND_DB);
  });

  it('一定の音なら、同じ画面のまま誤差幅が狭くなる（モードの切り替えは無い）', () => {
    const states = run(pinkNoise(SR * 60, 0.05, 13), 15);
    const bands = states.map((s) => s.diffUncertaintyDb!).sort((a, b) => a - b);
    expect(bands[bands.length >> 1]).toBeLessThan(0.2);
  });

  it('揺れる声でも、+6dB 動かせば誤差幅の外へ出て「変わった」と言える', () => {
    const before = swayingTalk(90, SR, 14);
    const after = swayingTalk(30, SR, 15, { gain: 2 });
    const signal = new Float32Array(before.length + after.length);
    signal.set(before);
    signal.set(after, before.length);
    const late = run(signal).filter((s) => s.frames * FRAME_MS / 1000 > 105);
    expect(late.length).toBeGreaterThan(0);
    for (const s of late) {
      expect(s.diffDb!).toBeGreaterThan(s.diffUncertaintyDb!);
    }
  });

  it('揺れの見積もりは、フェーダーを動かした段差に引きずられない', () => {
    // 普通の標準偏差だと段差そのものが「揺れ」に数えられ、大きく動かすほど
    // 段差が見えなくなる。隣どうしの差の中央値なら効くのは数か所だけ
    const flat = Array.from({ length: 240 }, (_, i) => 1 + 0.02 * Math.sin(i));
    const stepped = flat.map((p, i) => (i >= 120 ? p * 4 : p)); // +6dB
    const a = segmentSpreadDb(flat, 10)!;
    const b = segmentSpreadDb(stepped, 10)!;
    expect(b).toBeLessThan(a + 0.3);
  });
});

describe('表示の整形', () => {
  it('バーは 0..1 に収まる', () => {
    expect(barRatio(-120)).toBe(0);
    expect(barRatio(0)).toBe(1);
    expect(barRatio(10)).toBe(1);
    expect(barRatio(-35)).toBeGreaterThan(0);
    expect(barRatio(-35)).toBeLessThan(1);
  });
});

describe('VolumeMeter — 場所の測定（客席の音量差）', () => {
  const R = 16000;
  function withRef(): VolumeMeter {
    const m = new VolumeMeter(R);
    m.push(sine(1000, 2, 0.25, R));
    m.beginReference();
    m.push(sine(1000, ACTIVE_WINDOW_SEC, 0.25, R));
    expect(m.state.referenceResult).not.toBeNull();
    return m;
  }

  it('基準が無ければ始めない', () => {
    const m = new VolumeMeter(R);
    expect(m.beginPlace()).toBe(false);
    expect(m.state.placeCapturing).toBe(false);
  });

  it('押してから先の声10秒ぶんで測る。押す前の窓（前の席の声）は混ぜない', () => {
    const m = withRef();
    // 席を移って2秒。窓の8割はまだ基準の席の声
    m.push(sine(1000, 2, 0.125, R));
    expect(m.beginPlace()).toBe(true);
    m.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.125, R));
    expect(m.state.placeCapturing).toBe(true);
    expect(m.state.placeRemainingSec).toBeCloseTo(ACTIVE_WINDOW_SEC / 2, 0);
    m.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.125, R));
    const r = m.state.placeResult!;
    expect(m.state.placeCapturing).toBe(false);
    expect(r.diffDb).toBeCloseTo(-6.02, 1);
    expect(r.unsettled).toBe(false);
    expect(r.differentSound).toBe(false);
    // 基準はそのまま
    expect(m.state.referenceResult).not.toBeNull();
  });

  it('測っている間にレベルが変わったら、混合として印を付ける', () => {
    const m = withRef();
    m.beginPlace();
    // 前半と後半で 9dB 違う（有音の幅 12dB の内側なので、両方とも平均に入る）
    m.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.125, R));
    m.push(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.35, R));
    expect(m.state.placeResult!.unsettled).toBe(true);
  });

  it('基準と違う音を測ったら印を付ける', () => {
    const m = withRef();
    m.beginPlace();
    m.push(pinkNoise(ACTIVE_WINDOW_SEC * R, 0.1, 1));
    expect(m.state.placeResult!.differentSound).toBe(true);
  });

  it('基準を取り直すと、場所の測定は中止する', () => {
    const m = withRef();
    m.beginPlace();
    m.push(sine(1000, 2, 0.25, R));
    m.beginReference();
    expect(m.state.placeCapturing).toBe(false);
  });
});

describe('VolumeMeter — 場所の測定は基準より大きく下がった席も追う', () => {
  it('基準から 15dB 小さい席でも、弱い音節を落とさずに差を出す（比較の窓は 12dB で黙る）', () => {
    const R = 16000;
    const m = new VolumeMeter(R);
    const talk = (gain: number, sec: number, seed: number) => {
      const x = swayingTalk(sec, R, seed);
      for (let i = 0; i < x.length; i++) x[i] *= gain;
      return x;
    };
    m.push(talk(1, 5, 1));
    m.beginReference();
    m.push(talk(1, 30, 2));
    expect(m.state.referenceResult).not.toBeNull();
    const g = 10 ** (-15 / 20);
    m.push(talk(g, 2, 3));
    m.beginPlace();
    m.push(talk(g, 30, 4));
    const r = m.state.placeResult;
    expect(r).not.toBeNull();
    expect(r!.diffDb).toBeGreaterThan(-15 - r!.uncertaintyDb - 0.5);
    expect(r!.diffDb).toBeLessThan(-15 + r!.uncertaintyDb + 0.5);
  });
});

describe('VolumeMeter — 推移（基準なしで読める表示）', () => {
  const R = 16000;
  const feed = (m: VolumeMeter, x: Float32Array) => { for (let i = 0; i < x.length; i += R / 10) m.push(x.subarray(i, i + R / 10)); };

  it('基準を取らなくても、1秒ごとに点が打たれ、60点で打ち切る', () => {
    const m = new VolumeMeter(R);
    feed(m, swayingTalk(70, R, 1));
    const t = m.state.trend;
    expect(m.state.referenceResult).toBeNull();
    expect(t.points).toHaveLength(TREND_POINTS);
    expect(t.points.filter((p) => p !== null).length).toBeGreaterThan(TREND_POINTS * 0.8);
  });

  it('大きさが変わっていない話し声では、点の9割以上が帯の中に入る（0 の線は30秒以上前の点の中央値）', () => {
    const m = new VolumeMeter(R);
    feed(m, swayingTalk(90, R, 2));
    const { points, bandDb } = m.state.trend;
    const p = points.filter((v): v is number => v !== null);
    const mid = trendBaseline(points)!;
    const inside = p.filter((v) => Math.abs(v - mid) <= bandDb).length / p.length;
    expect(bandDb).toBeGreaterThan(1);
    expect(inside).toBeGreaterThanOrEqual(0.9);
  });

  it('+6dB 上げると、上げた後の点は大半が帯の外に出る', () => {
    const m = new VolumeMeter(R);
    feed(m, swayingTalk(60, R, 3));
    feed(m, swayingTalk(30, R, 4, { gain: 2 }));
    const { points, bandDb } = m.state.trend;
    // 画面の 0 の線（30〜60秒前の中央値）は上げる前の声で決まる
    const after = points.slice(-20).filter((v): v is number => v !== null);
    const base = trendBaseline(points)!;
    expect(after.length).toBeGreaterThan(10);
    expect(after.filter((v) => v - base > bandDb).length / after.length).toBeGreaterThanOrEqual(0.8);
  });

  it('声が途切れている間は点を打たない（文の間で沈んだ点を大きさの変化に見せない）', () => {
    const m = new VolumeMeter(R);
    feed(m, swayingTalk(20, R, 5));
    feed(m, silence(40, R));
    const last = m.state.trend.points.slice(-3);
    expect(last.every((v) => v === null)).toBe(true);
  });

  it('一定の音なら帯はほぼ 0', () => {
    const m = new VolumeMeter(R);
    feed(m, sine(1000, 40, 0.2, R));
    expect(m.state.trend.bandDb).toBeLessThan(0.2);
  });
});

describe('VolumeMeter — 推移の「30〜60秒前」', () => {
  const R = 16000;
  const feed = (m: VolumeMeter, x: Float32Array) => { for (let i = 0; i < x.length; i += R / 10) m.push(x.subarray(i, i + R / 10)); };

  it('30秒以上前の点が揃うまでは比べない（開いて40秒の時点で 20〜40秒前を「30〜60秒前」と言わない）', () => {
    const m = new VolumeMeter(R);
    feed(m, sine(1000, 40, 0.2, R));
    // 窓が埋まる 10 秒後から点が打たれるので、40 秒で点は約 30 個。30秒以上前の点はまだ無い
    expect(trendComparable(m.state.trend.points)).toBe(false);
    feed(m, sine(1000, 20, 0.2, R));
    expect(trendComparable(m.state.trend.points)).toBe(true);
  });

  it('0 の線は 30秒以上前の点だけで決まる', () => {
    const pts: (number | null)[] = [...Array(30).fill(-20), ...Array(30).fill(-10)];
    expect(trendBaseline(pts)).toBe(-20);
  });
});

describe('p56ThresholdDb（P.56 方式の下限。検証用、#28 で採らなかった）', () => {
  it('暗騒音だけで分布が狭ければ解が無く、何も有音と数えない', () => {
    const noise = Array.from({ length: 200 }, (_, i) => -60 + ((i * 37) % 7) - 3);
    expect(p56ThresholdDb(noise, 8)).toBe(Number.POSITIVE_INFINITY);
  });

  it('声と間が混ざれば、下限は声の山より下・暗騒音より上に来る', () => {
    const talk = Array.from({ length: 120 }, (_, i) => -20 - (i % 10));
    const pause = Array.from({ length: 80 }, () => -60);
    const c = p56ThresholdDb([...talk, ...pause], 8)!;
    expect(c).toBeLessThan(-20);
    expect(c).toBeGreaterThan(-60);
  });

  it('全体が下がれば下限も同じだけ下がる（基準に縛られない）', () => {
    const talk = Array.from({ length: 120 }, (_, i) => -20 - (i % 10));
    const a = p56ThresholdDb(talk, 4)!;
    const b = p56ThresholdDb(talk.map((d) => d - 3), 4)!;
    expect(Number.isFinite(a)).toBe(true);
    expect(b - a).toBeCloseTo(-3, 3);
  });
});
