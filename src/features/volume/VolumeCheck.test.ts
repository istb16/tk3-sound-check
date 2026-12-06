import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { page } from 'vitest/browser';

// vi.mock はホイストされるため、他のインポートより先に実行される
vi.mock('../../lib/audio/capture.ts', () => ({
  startMonitor: vi.fn(),
}));

import VolumeCheck from './VolumeCheck.svelte';
import { startMonitor } from '../../lib/audio/capture.ts';
import { ACTIVE_MAX_SPAN_SEC, ACTIVE_WINDOW_SEC } from './level.ts';
import { pinkNoise, sine, swayingTalk } from '../../test-support/signals.ts';

/**
 * ボリュームチェックのUI。マイクはモックし、テスト側から任意の波形を流し込む。
 *
 * 測定そのもの（A特性・Leq・クリップ計数）は level.test.ts が見る。
 * ここで見るのは、状態遷移と、基準を取ったときに差が出ることと、
 * 画面を離れたらマイクが閉じることの3つ。
 */

const SR = 8000; // テストを速くするため低めにする。A特性は1kHzで0dBに正規化される

let app: Record<string, unknown> | null = null;
let feed: ((chunk: Float32Array) => void) | null = null;
let stopSpy = vi.fn();

function mountApp(lang: 'ja' | 'en' = 'ja'): void {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(VolumeCheck, { target, props: { lang } });
}

/**
 * startMonitor が成功し、onChunk を feed として取り出せるようにする。
 * `autoGainControl` は「端末側のAGCを切れなかった」端末を作るためのもの。
 */
function mockMonitorOk(deviceLabel = 'テスト用マイク', autoGainControl = false): void {
  vi.mocked(startMonitor).mockImplementation(async (onChunk) => {
    feed = onChunk;
    return { stop: stopSpy, sampleRate: SR, deviceLabel, autoGainControl };
  });
}

/**
 * 画面を開く。**開始ボタンを押す手順は無い**——開いた時点で測り始める。
 * 起動が決着（測定中の画面 or 失敗の断り）するまで待つ。
 */
async function startApp(lang: 'ja' | 'en' = 'ja'): Promise<void> {
  mountApp(lang);
  await vi.waitFor(() => {
    expect(document.querySelector('.readout, .error')).not.toBeNull();
  });
}

const bigText = (): string => document.querySelector('.big')?.textContent?.trim() ?? '';
const peakText = (): string =>
  document.querySelector('.peak-row .mono')?.textContent?.trim() ?? '';

beforeEach(() => {
  // 基準は localStorage に自動保存されるので、テストごとに消す。
  // 消さないと前のテストの基準が「前回の基準」として復元されてしまう
  localStorage.clear();
  document.body.innerHTML = '';
  feed = null;
  stopSpy = vi.fn();
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) { unmount(app); app = null; }
  document.body.innerHTML = '';
  // **後片付けでも消す。** 別のテストファイル（App.test.ts）も同じ origin の
  // localStorage を見るので、基準を保存したまま終わると、同じマイク名で開いた
  // あちらの画面に「前回の基準」が復元されて「基準を計測する」が出なくなる
  localStorage.clear();
});

describe('ボリュームチェック — 画面を開いたとき', () => {
  it('「測定を開始」の画面を挟まず、そのまま基準を測れる画面を出す', async () => {
    // マイクを開かないと何一つ表示できない機能なので、開始前の画面には
    // 押すべきボタンが1つしか無く、読んで決めることも無い。
    // 会場でフェーダーの前に立っている人に1枚踏ませる理由が無い
    mockMonitorOk();
    await startApp();

    await expect.element(page.getByText('測定中', { exact: true })).toBeVisible();
    await expect.element(page.getByRole('button', { name: '基準を計測する' })).toBeVisible();
    expect(document.body.textContent).not.toContain('測定を開始');
  });

  it('開いたときに開くマイクは1本だけ', async () => {
    mockMonitorOk();
    await startApp();
    expect(vi.mocked(startMonitor)).toHaveBeenCalledTimes(1);
  });
});

describe('ボリュームチェック — 測定中', () => {
  it('測定中の画面には、測っているマイク名が出る', async () => {
    mockMonitorOk('USB Audio CODEC');
    await startApp();

    await expect.element(page.getByText('測定中')).toBeVisible();
    await expect.element(page.getByText(/USB Audio CODEC/)).toBeInTheDocument();
  });

  it('基準を取るまで dB を出さない', async () => {
    // 校正されていない絶対dBFSは単独では何も指していない。意味を持つのは差だけで、
    // 主役を隠しておいて脇にピークだけ残すと、それが「いまのレベル」として読まれる
    mockMonitorOk();
    await startApp();

    // 振幅0.5の正弦波 → 実効値 -9.03dBFS。窓は埋まるが、基準がまだ無い
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    await expect.element(page.getByText(/「基準を計測する」を押すと/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('-9.0');
    expect(peakText()).toBe('--');
  });

  it('基準は窓が埋まるのを待たずに押せる（遡らないので待つ理由が無い）', async () => {
    mockMonitorOk();
    await startApp();

    await expect.element(page.getByRole('button', { name: '基準を計測する' })).toBeEnabled();
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
  });

  it('基準を測っている間は残り秒数を主役の位置に出し、押し直しは塞ぐ', async () => {
    // 基準は押した時点から先の10秒で測る。遡って測ると、押す前に起きた
    // レベル変化（客席へ歩く、演目が変わる）が基準に焼き付く
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();

    await expect.element(page.getByText('基準を測っています')).toBeVisible();
    await expect.poll(bigText).toBe('声があと 10 秒ぶん');
    await expect.element(page.getByRole('button', { name: '基準を計測する' })).toBeDisabled();

    feed!(sine(1000, 1, 0.5, SR));
    await expect.poll(bigText).toBe('声があと 9 秒ぶん');

    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
  });

  it('相対値であることを測定中も断る', async () => {
    mockMonitorOk();
    await startApp();
    await expect.element(page.getByText(/dB\(A\) ではありません/)).toBeInTheDocument();
  });
});

describe('ボリュームチェック — 基準との差', () => {
  it('基準を取った直後の差はゼロ', async () => {
    mockMonitorOk();
    await startApp();

    await expect.element(page.getByText('基準を取ってください')).toBeVisible();

    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
  });

  it('音量が倍（+6dB）になると差が +6.0 と出る', async () => {
    mockMonitorOk();
    await startApp();

    // 押してからの10秒が基準になる
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));

    // 窓をすべて置き換える長さを流す
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/\+6\.0dB/);
  });

  it('基準を取っても絶対値は出さない。出すのは差とピークだけ', async () => {
    // 基準前に絶対値を隠すのに基準後は出す、では理屈が通らない。
    // -15.1 は差を作るための中間結果であって、読んで何かを決める数字ではない
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));

    await expect.poll(bigText).toMatch(/変化なし/);
    // 「基準 -15.1 / 現在 -15.1」の並びは消した
    expect(document.querySelector('.values')).toBeNull();
    // ピークは差を出している間だけ見せる（入力段が0に当たるかは別の話だが、
    // 主役を隠している画面に dB を1つだけ残さない）
    await expect.poll(peakText).toMatch(/^-\d+\.\d dB$/);
  });

  it('基準を消すと dB も消える', async () => {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    await page.getByRole('button', { name: '基準を消す' }).click();
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(peakText()).toBe('--');
  });
});

describe('ボリュームチェック — 収束中（フェーダーを動かした直後）', () => {
  /** 基準を取ったところまで進める */
  async function withReference(): Promise<void> {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
  }

  it('窓が置き換わるまでは、数値がまだ動くことと残り秒数を出す', async () => {
    // +6dB 動かした5秒後の表示は移動窓の必然で +4.0dB になる。ここで
    // 「あと2dB足りない」と読まれてもう一段動かされるのがいちばん重い誤読なので、
    // 収束済みの +4.0dB と見分けがつく形にする
    await withReference();

    feed!(sine(1000, 5, 0.5, SR));
    await expect.poll(bigText).toMatch(/\+4\.0dB/);
    await expect.element(page.getByText(/声があと 5 秒ぶんで確定します/)).toBeVisible();
    expect(document.querySelector('.big.settling')).not.toBeNull();
  });

  it('窓が置き換わりきると断りが消え、真の変化量になる', async () => {
    await withReference();

    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/\+6\.0dB/);
    expect(document.body.textContent).not.toContain('ぶんで確定します');
    expect(document.querySelector('.big.settling')).toBeNull();
  });

  it('レベルが変わっていなければ断りを出さない', async () => {
    await withReference();

    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    expect(document.body.textContent).not.toContain('ぶんで確定します');
  });
});

describe('ボリュームチェック — 基準を測っている間のレベル変化', () => {
  it('取り直すまで断り続け、数値を確定した顔にしない', async () => {
    // 基準を遡らせないことで押す前のレベル変化は混ざらなくなったが、
    // 測っている10秒の最中に変われば同じ混合が焼き付く。しかも窓が
    // 入れ替われば収束中の断りは消えるので、これが無いと確定した顔で出る
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();

    // 押した3秒後にフェーダーが +6dB 動いた形
    feed!(sine(1000, 3, 0.25, SR));
    feed!(sine(1000, ACTIVE_WINDOW_SEC - 3, 0.5, SR));

    await expect.element(page.getByText(/基準を測っている間にレベルが変わりました/))
      .toBeVisible();
    expect(document.querySelector('.big.settling')).not.toBeNull();

    // 窓が入れ替わると収束中は消えるが、基準の汚れは消えない
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(() => document.body.textContent?.includes('ぶんで確定します')).toBe(false);
    await expect.element(page.getByText(/基準を測っている間にレベルが変わりました/))
      .toBeVisible();

    // 取り直せば消える
    await page.getByRole('button', { name: '基準を消す' }).click();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    expect(document.body.textContent).not.toContain('基準を測っている間に');
  });
});

describe('ボリュームチェック — 帯域ごとに変化量が違うとき', () => {
  it('低域だけが動いたときは重み付け無しの差を並べて断る', async () => {
    // 「同じ端末・同じ場所なら差は正しい」が成り立つのは全帯域が一律に
    // 動いたときだけ。サブのフェーダーを上げると、A特性の主役はほとんど動かない
    mockMonitorOk();
    await startApp();

    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    // 60Hz を足す。A特性では約27dB落ちるので主役はほぼ動かないが、
    // 入力に入っているエネルギーは4倍になっている
    const mixed = sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR);
    const low = sine(60, ACTIVE_WINDOW_SEC, 0.5, SR);
    for (let i = 0; i < mixed.length; i++) mixed[i] += low[i];
    feed!(mixed);

    await expect.element(page.getByText(/広帯域では \+7\.0 dB/)).toBeVisible();
    await expect.element(page.getByText(/帯域ごとに変化量が違う/)).toBeVisible();
  });

  it('全帯域が一律に動いたときは2つ目の数字を出さない', async () => {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));

    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/\+6\.0dB/);
    expect(document.body.textContent).not.toContain('広帯域では');
  });
});

describe('ボリュームチェック — 端末の限界', () => {
  it('割れる手前でも、限界に張り付いていれば差が縮むことを断る', async () => {
    // 0.98 に届かないので音割れは「なし」のまま。ここで何も出さないと、
    // 警告が無いまま差だけが小さくなる
    mockMonitorOk();
    await startApp();

    feed!(sine(1000, 3, 0.9, SR));
    await expect.element(page.getByText(/入力が限界に近い状態/)).toBeVisible();
    await expect.element(page.getByText(/変化量が実際より小さく出ます/)).toBeVisible();
  });

  it('余裕のあるレベルでは何も言わない', async () => {
    mockMonitorOk();
    await startApp();

    feed!(sine(1000, 3, 0.3, SR));
    await expect.element(page.getByText('測定中', { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain('入力が限界に近い');
  });
});

describe('ボリュームチェック — 端末のAGC', () => {
  it('AGCを切れなかった端末では、どの数字より先に断る', async () => {
    // 制約に autoGainControl: false を渡しても、Android にはプラットフォーム層で
    // AGCが入る機種がある。**AGCがONならこの機能そのものが成立しない**
    mockMonitorOk('内蔵マイク', true);
    await startApp();

    await expect.element(page.getByText(/自動ゲイン調整を切れませんでした/)).toBeVisible();
    await expect.element(page.getByText(/変化量は信用できません/)).toBeVisible();
  });

  it('切れている端末では何も言わない', async () => {
    mockMonitorOk('内蔵マイク', false);
    await startApp();

    await expect.element(page.getByText('測定中', { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain('自動ゲイン調整');
  });
});

describe('ボリュームチェック — 音割れ', () => {
  it('割れていた時間を出し、窓を過ぎると自分で消える', async () => {
    mockMonitorOk();
    await startApp();

    const clipped = new Float32Array(SR);
    for (let i = 100; i < 200; i++) clipped[i] = 0.99;
    feed!(clipped);
    await expect.element(page.getByText('直近10秒のうち 0.1 秒')).toBeVisible();

    feed!(new Float32Array(SR * 11));
    await expect.element(page.getByText('なし')).toBeVisible();
  });

  it('割れっぱなしでも桁が壊れない', async () => {
    // 「回数」で数えていたころは、クリップした波形が半周期ごとに閾値を割るため
    // 1kHz を3dB突っ込んだだけで「10秒で20000回」と表示されていた
    mockMonitorOk();
    await startApp();

    const n = SR * 10;
    const overdriven = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      overdriven[i] = Math.max(-1, Math.min(1, 1.41 * Math.sin((2 * Math.PI * 1000 * i) / SR)));
    }
    feed!(overdriven);
    await expect.element(page.getByText('直近10秒のうち 10.0 秒')).toBeVisible();
  });
});

describe('ボリュームチェック — 停止と後片付け', () => {
  it('停止するとマイクを閉じ、説明と開始ボタンの画面に戻る', async () => {
    mockMonitorOk();
    await startApp();
    await expect.element(page.getByText('測定中')).toBeVisible();

    await page.getByRole('button', { name: '停止' }).click();
    expect(stopSpy).toHaveBeenCalled();
    await expect.element(page.getByRole('button', { name: '測定を開始' })).toBeVisible();
  });

  it('画面を離れたらマイクを閉じる', async () => {
    mockMonitorOk();
    await startApp();
    await expect.element(page.getByText('測定中')).toBeVisible();

    unmount(app!);
    app = null;
    expect(stopSpy).toHaveBeenCalled();
  });

  it('停止すると基準も測定値も残さない', async () => {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    await page.getByRole('button', { name: '停止' }).click();
    await page.getByRole('button', { name: '測定を開始' }).click();

    // 測り直しなので基準は戻らない。基準は遡らないので、窓の待ち時間も出ない
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
  });
});

describe('ボリュームチェック — 前回の基準（リロードをまたぐ）', () => {
  /**
   * 画面ごと作り直す。**リロード・画面遷移・タブ破棄がこの形である。**
   * 中断からの再開とは違い、コンポーネントの状態は何も残らない。
   */
  async function remount(): Promise<void> {
    if (app) { unmount(app); app = null; }
    document.body.innerHTML = '';
    feed = null;
    await startApp();
  }

  it('同じマイクなら復元し、そのまま差を出す。復元したことは画面に出す', async () => {
    // 取り直しのコストは声10秒（喋りが疎な会場なら壁時計で20〜30秒）。
    // ただし**黙って使い始めない**——復元した基準から始めると +0.0dB 付近から
    // 動くので、取られたことに気づけない
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    await remount();
    await expect.element(page.getByText(/前回の基準を使っています/)).toBeVisible();

    // 基準を取り直さずに差が出る（窓が満たされるのは待つ）
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/\+6\.0dB/);
  });

  it('取り直しを始めたら、古い基準は戻ってこない', async () => {
    // 置き換えるつもりで測り始めたのだから、古いほうが生き残ってはいけない。
    // 残すと、測定が中断で流れたときに**置き換えたはずの基準が戻ってくる**
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    // 取り直しを始めるが、揃う前に画面が作り直される（リロード・タブ破棄）
    await page.getByRole('button', { name: '基準を消す' }).click();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, 2, 0.25, SR));
    await remount();

    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(document.body.textContent).not.toContain('前回の基準');
  });

  it('別のマイクなら復元しない', async () => {
    // 感度の違う機材の値を引き算しても、意味の無い数字が出るだけである
    mockMonitorOk('内蔵マイク');
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    mockMonitorOk('USB Audio CODEC');
    await remount();
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(document.body.textContent).not.toContain('前回の基準');
  });

  it('停止したら、保存した基準も復元しない', async () => {
    // 停止は「この測定は終わり」という唯一の明確な意思表示である。それを黙って
    // 裏返して10分以内の再訪で復元したら、停止が何をしたのか説明できない
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    await page.getByRole('button', { name: '停止' }).click();
    await remount();
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(document.body.textContent).not.toContain('前回の基準');
  });

  it('基準を消したら、保存した基準も復元しない', async () => {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    await page.getByRole('button', { name: '基準を消す' }).click();
    await remount();
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(document.body.textContent).not.toContain('前回の基準');
  });

  it('基準を取り直すと「前回の基準」の断りは消える', async () => {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);

    await remount();
    await expect.element(page.getByText(/前回の基準を使っています/)).toBeVisible();

    await page.getByRole('button', { name: '基準を消す' }).click();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    expect(document.body.textContent).not.toContain('前回の基準');
  });
});

describe('ボリュームチェック — 起動中の割り込み', () => {
  /** 解決をテスト側から制御できる startMonitor */
  function deferredMonitor(): { resolve: () => void } {
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    vi.mocked(startMonitor).mockImplementation(async (onChunk) => {
      feed = onChunk;
      await gate;
      return {
        stop: stopSpy, sampleRate: SR, deviceLabel: 'テスト用マイク', autoGainControl: false,
      };
    });
    return { resolve: release };
  }

  it('許可待ちの間に画面を離れたらマイクを閉じる', async () => {
    const gate = deferredMonitor();
    mountApp();
    // 開いた時点で許可を求めている。そのダイアログが出たまま戻るボタンを押した状態
    await vi.waitFor(() => expect(vi.mocked(startMonitor)).toHaveBeenCalled());

    unmount(app!);
    app = null;

    gate.resolve();
    await vi.waitFor(() => expect(stopSpy).toHaveBeenCalled());
  });

  it('起動中はボタンを塞ぎ、マイクが2本開かない', async () => {
    const gate = deferredMonitor();
    mountApp();
    // 自動で始まっているので、押せる開始ボタンは出さない
    await expect.element(page.getByRole('button', { name: '測定を開始' })).toBeDisabled();
    gate.resolve();

    await expect.element(page.getByText('測定中', { exact: true })).toBeVisible();
    expect(vi.mocked(startMonitor)).toHaveBeenCalledTimes(1);
  });
});

describe('ボリュームチェック — エラー', () => {
  it('マイクを拒否されると許可を促す', async () => {
    const denied = new Error('denied');
    denied.name = 'NotAllowedError';
    vi.mocked(startMonitor).mockRejectedValue(denied);

    await startApp();
    await expect.element(page.getByText(/マイクへのアクセスが拒否されました/)).toBeVisible();
    await expect.element(page.getByRole('button', { name: 'もう一度試す' })).toBeVisible();
  });

  it('その他の失敗は理由付きで出す', async () => {
    vi.mocked(startMonitor).mockRejectedValue(new Error('AudioWorklet is not available'));

    await startApp();
    await expect.element(page.getByText(/AudioWorklet is not available/)).toBeVisible();
  });

  it('エラーのあとに再試行できる', async () => {
    vi.mocked(startMonitor).mockRejectedValueOnce(new Error('busy'));
    await startApp();
    await expect.element(page.getByRole('button', { name: 'もう一度試す' })).toBeVisible();

    mockMonitorOk();
    await page.getByRole('button', { name: 'もう一度試す' }).click();
    await expect.element(page.getByText('測定中')).toBeVisible();
  });
});

describe('ボリュームチェック — 言語', () => {
  it('EN では英語で表示される', async () => {
    mockMonitorOk();
    await startApp('en');

    await expect.element(page.getByText('Measuring')).toBeVisible();
    await expect.element(page.getByRole('button', { name: 'Measure reference' })).toBeVisible();
    await expect.element(page.getByText(/not calibrated/)).toBeInTheDocument();
  });
});
describe('ボリュームチェック — 計測が止まったとき', () => {
  /** 基準を取れる状態まで進める */
  async function measureAndSetReference(): Promise<void> {
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
  }

  it('チャンクが途切れたら計測を止め、マイクも閉じてそう伝える', async () => {
    // 固まった「+3.5dB」は正しい測定値と見分けがつかない。そのまま
    // フェーダーを動かされるのが最悪の結末なので、黙って固まらない
    mockMonitorOk();
    await startApp();
    feed!(sine(1000, 1, 0.5, SR));

    await expect.element(page.getByText('計測が止まりました')).toBeVisible();
    await expect.element(page.getByRole('button', { name: '測定を再開' })).toBeVisible();
    expect(stopSpy).toHaveBeenCalled();
  });

  it('中断しても基準は捨てない', async () => {
    // 中断中に会場の状態は変わっている。基準を捨てると
    // 「さっきと比べてどうか」を取り戻す手立てが無くなる
    mockMonitorOk();
    await startApp();
    await measureAndSetReference();

    await expect.element(page.getByText('計測が止まりました')).toBeVisible();
    await expect.element(page.getByText('基準は保持しています。')).toBeVisible();

    await page.getByRole('button', { name: '測定を再開' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    // 基準が残っているので、窓が埋まれば差の表示に戻る
    await expect.poll(bigText).toMatch(/変化なし/);
    await expect.element(page.getByRole('button', { name: '基準を消す' })).toBeVisible();
  });

  it('再開直後は窓が埋まるまで差を出さない', async () => {
    // 再開では基準を持ち越すが解析器は作り直すので、窓は空から始まる。
    // そのまま差を出すと、フェーダーを触っていないのに +7dB のような値が出て
    // 10秒かけて真値に寄っていく——基準前の絶対値より質の悪い、
    // 「意味のある形をした嘘」になる
    mockMonitorOk();
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    await page.getByRole('button', { name: '測定を再開' }).click();
    feed!(sine(1000, 1, 0.25, SR)); // 基準より6dB小さい音。差を出せば嘘が見える
    await expect.poll(bigText).toBe('声があと 9 秒ぶん');
    expect(peakText()).toBe('--');
    // 基準が生きていることは伝える（消えたと誤解されると取り直されてしまう）
    await expect.element(page.getByText('基準は保持しています。')).toBeVisible();
  });

  it('基準より大きく下げた音は追わず、古い値だと言い続ける', async () => {
    // ゲートの閾値は基準より下へ降りない（降ろすと、間が長引いたときに暗騒音を
    // 有音と判定して確定した顔で -27dB を出す）。その代償として、基準から
    // ACTIVE_RANGE_DB を超えて下げた音は追えなくなる。
    //
    // **そのとき出るのは -20dB ではなく、古い値と経過秒である。** 「フェーダーを
    // 20dB下げた」と「番組が止まって暗騒音だけになった」はマイクから見て同じ
    // なので、区別できないほうへ確信を持った数字を出すより、古いと言うほうを採る。
    // 経過秒が伸び続けるので、取り直す判断は読む側でできる
    mockMonitorOk();
    await startApp();
    await measureAndSetReference();
    await expect.poll(bigText).toMatch(/変化なし/);

    // 窓は実時間で ACTIVE_MAX_SPAN_SEC 遡れるので、それを越えるまで流す
    feed!(sine(1000, ACTIVE_MAX_SPAN_SEC + 5, 0.05, SR)); // -20dB
    await expect.element(page.getByText(/秒前の声で測った値です/)).toBeVisible();
    expect(document.body.textContent).not.toContain('-20.0');
    expect(document.querySelector('.big.settling')).not.toBeNull();
  });

  it('再開したときに別のマイクが開いていたら基準を捨てて理由を出す', async () => {
    // 感度の違う機材の値を引き算しても、意味の無い数字が出るだけである
    mockMonitorOk('内蔵マイク');
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    mockMonitorOk('USB Audio CODEC');
    await page.getByRole('button', { name: '測定を再開' }).click();

    await expect.element(page.getByText(/基準を破棄しました/)).toBeVisible();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.element(page.getByText(/「基準を計測する」を押すと/)).toBeInTheDocument();
  });

  it('再開したときに同じマイクか確かめられなければ基準を捨てる', async () => {
    // マイク名が取れない環境では、機材が変わっても名前の食い違いが出ない。
    // 確かめられないまま持ち越すと、感度の違う機材の差を平気で表示することになる。
    // 取り直しは10秒で済むが、別の機材との差は取り返せない
    mockMonitorOk('');
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    await page.getByRole('button', { name: '測定を再開' }).click();

    await expect.element(page.getByText(/同じマイクかを確認できなかったため/)).toBeVisible();
    // 「別のマイクが開いた」とは言わない。確かめていないことを断定しない
    expect(document.body.textContent).not.toContain('別のマイクが開いたため');
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.element(page.getByText(/「基準を計測する」を押すと/)).toBeInTheDocument();
  });

  it('同じマイクが戻ってきたことを確かめられれば基準は残る', async () => {
    mockMonitorOk('USB Audio CODEC');
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    await page.getByRole('button', { name: '測定を再開' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));

    await expect.poll(bigText).toMatch(/変化なし/);
    expect(document.body.textContent).not.toContain('破棄しました');
  });

  it('基準を取る前の中断では破棄を知らせない（捨てるものが無い）', async () => {
    mockMonitorOk('');
    await startApp();
    feed!(sine(1000, 1, 0.5, SR));
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    await page.getByRole('button', { name: '測定を再開' }).click();
    // 基準が無いので「基準を取ってください」に戻るだけ（窓の待ち時間は出ない）
    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(document.body.textContent).not.toContain('破棄しました');
  });

  it('前回の破棄理由が次の再開に残らない', async () => {
    // onStart のガードは基準が無いときに代入ごと飛ばすので、resume() で消さないと
    // 「別のマイクが開いたため破棄しました」が、破棄も機材の変更も起きていない
    // 次の再開にそのまま残る。起きていない事象を報告する測定器になる
    mockMonitorOk('内蔵マイク');
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    mockMonitorOk('USB Audio CODEC');
    await page.getByRole('button', { name: '測定を再開' }).click();
    await expect.element(page.getByText(/別のマイクが開いたため/)).toBeVisible();

    // 基準を取り直さないまま、同じマイクでもう一度中断して再開する
    feed!(sine(1000, 1, 0.5, SR));
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();
    await page.getByRole('button', { name: '測定を再開' }).click();

    await expect.element(page.getByText('基準を取ってください')).toBeVisible();
    expect(document.body.textContent).not.toContain('別のマイクが開いたため');
  });

  it('再開に失敗しても基準は捨てない', async () => {
    // 「基準は保持しています」と出した直後に、黙って捨てるのが最も質の悪い裏切り
    mockMonitorOk();
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    vi.mocked(startMonitor).mockRejectedValueOnce(new Error('device busy'));
    await page.getByRole('button', { name: '測定を再開' }).click();
    await expect.element(page.getByText(/測定を開始できませんでした/)).toBeVisible();

    mockMonitorOk();
    await page.getByRole('button', { name: 'もう一度試す' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    await expect.element(page.getByRole('button', { name: '基準を消す' })).toBeVisible();
  });

  it('基準を取り直したら「破棄しました」の断りは消える', async () => {
    // 残したままだと、すぐ下に出ている基準値と矛盾する
    mockMonitorOk('内蔵マイク');
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    mockMonitorOk('USB Audio CODEC');
    await page.getByRole('button', { name: '測定を再開' }).click();
    await expect.element(page.getByText(/基準を破棄しました/)).toBeVisible();

    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    expect(document.body.textContent).not.toContain('基準を破棄しました');
  });

  it('中断からそのまま停止すると基準も消える', async () => {
    mockMonitorOk();
    await startApp();
    await measureAndSetReference();
    await expect.element(page.getByText('計測が止まりました')).toBeVisible();

    await page.getByRole('button', { name: '停止' }).click();
    await page.getByRole('button', { name: '測定を開始' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.5, SR));
    await expect.element(page.getByText(/「基準を計測する」を押すと/)).toBeInTheDocument();
  });
});


describe('ボリュームチェック — 話し声の揺れ', () => {
  // 話し声は文ごとに大きさが揺れ、声10秒ぶんの平均はフェーダーに触れていなくても
  // ±1〜2.5dB 動く。それを 0.1dB 刻みで出していたので「変わっていないのに
  // 変わったと出る」と読まれていた

  it('揺れる声で触れていなければ、数字ではなく「変化なし」と見分けられない幅を出す', async () => {
    mockMonitorOk();
    await startApp();
    feed!(swayingTalk(40, SR, 21));
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(swayingTalk(80, SR, 22));

    await expect.poll(bigText).toMatch(/変化なし/);
    await expect.element(page.getByText(/dB より小さい変化は、声の揺れと見分けられません/)).toBeVisible();
    // 「レベルが変わりました」（収束中）も出さない
    expect(document.body.textContent).not.toContain('レベルが変わりました');
    // 細かく合わせたいときの選択肢として、一定の音の案内を添える（必須ではない）
    await expect.element(page.getByText(/流さなくても使えます/)).toBeInTheDocument();
  });

  it('揺れる声でも大きく動かせば、0.5dB 刻みの数字と誤差幅を出す', async () => {
    mockMonitorOk();
    await startApp();
    feed!(swayingTalk(40, SR, 23));
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(swayingTalk(60, SR, 24));
    feed!(swayingTalk(30, SR, 25, { gain: 2 }));   // +6dB

    await expect.poll(bigText).toMatch(/^\+\d+\.[05]dB$/);
    await expect.element(page.getByText(/^誤差 ±\d+\.\d dB$/)).toBeVisible();
  });

  it('一定の音なら同じ画面のまま 0.1dB 刻みで出し、一定の音の案内は出さない', async () => {
    mockMonitorOk();
    await startApp();
    // 同じ乱数系列を流し続ける（系列ごとにA特性後のレベルが 0.2dB ほど違うため）
    const noise = pinkNoise(SR * 40, 0.05, 26);
    feed!(noise.subarray(0, SR * 15));
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(noise.subarray(SR * 15, SR * 28));
    feed!(noise.subarray(SR * 28).map((v) => v * 1.1885));   // +1.5dB

    await expect.poll(bigText).toMatch(/^\+1\.[4-6]dB$/);
    expect(document.body.textContent).not.toContain('流さなくても使えます');
  });
});

describe('ボリュームチェック — 場所ごとの記録（客席の音量差）', () => {
  async function withReference(): Promise<void> {
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
  }
  /** 席を移り、座ってから「この場所を測る」を押し、声10秒ぶん流す */
  async function measureAt(amp: number): Promise<void> {
    feed!(sine(1000, 2, amp, SR)); // 移動の直後。窓の大半はまだ前の席
    await page.getByRole('button', { name: 'この場所を測る' }).click();
    await expect.element(page.getByText(/この場所を測っています/)).toBeVisible();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, amp, SR));
    await expect.poll(() => document.querySelector('.place-capturing')).toBeNull();
  }
  const rows = (): string[] =>
    [...document.querySelectorAll('.place-row')].map((r) => r.textContent?.replace(/\s+/g, ' ').trim() ?? '');

  it('基準を取るまでは記録の欄を出さない', async () => {
    mockMonitorOk();
    await startApp();
    expect(document.querySelector('.places')).toBeNull();
  });

  it('押してから先の声で測る。移動直後の窓の値（前の席の声との混合）は記録しない', async () => {
    await withReference();
    await measureAt(0.125);
    await expect.poll(rows).toHaveLength(2);
    expect(rows()[1]).toMatch(/場所1.*-6\.0 dB/);
  });

  it('記録を並べ、いちばん大きい場所と小さい場所の差を出す。消すと計算し直す', async () => {
    await withReference();
    await measureAt(0.125); // -6dB
    await measureAt(0.5);   // +6dB
    await expect.poll(rows).toHaveLength(3);
    const r = rows();
    expect(r[0]).toContain('基準の場所');
    expect(r[1]).toMatch(/場所1.*-6\.0 dB/);
    expect(r[2]).toMatch(/場所2.*\+6\.0 dB/);
    await expect.element(page.getByText(/いちばん大きい場所と小さい場所の差: 12\.0 dB/)).toBeVisible();

    await page.getByRole('button', { name: '場所2を消す' }).click();
    await expect.poll(rows).toHaveLength(2);
    await expect.element(page.getByText(/いちばん大きい場所と小さい場所の差: 6\.0 dB/)).toBeVisible();
  });

  it('基準と同じなら「変化なし」と並べ、差があるとは言わない', async () => {
    await withReference();
    await measureAt(0.25);
    await expect.poll(rows).toHaveLength(2);
    expect(rows()[1]).toContain('変化なし');
    await expect.element(page.getByText(/すべて誤差/)).toBeVisible();
  });

  it('測っている間にレベルが変わったら記録せず、測り直しを頼む', async () => {
    await withReference();
    await page.getByRole('button', { name: 'この場所を測る' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.125, SR));
    feed!(sine(1000, ACTIVE_WINDOW_SEC / 2, 0.35, SR));
    await expect.element(page.getByText(/測っている間にレベルが変わったので記録しませんでした/)).toBeVisible();
    expect(rows()).toHaveLength(0);
  });

  it('基準を消すと記録も消える（記録はその基準との差だから）', async () => {
    await withReference();
    await measureAt(0.125);
    await expect.poll(rows).toHaveLength(2);

    await page.getByRole('button', { name: '基準を消す' }).click();
    expect(document.querySelector('.places')).toBeNull();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    expect(rows()).toHaveLength(0);
  });
});

describe('ボリュームチェック — 声の大きさの推移（基準なしで読める）', () => {
  it('基準を取らなくても推移が出る。声が足りないうちは比較を言わない', async () => {
    mockMonitorOk();
    await startApp();
    feed!(sine(1000, 15, 0.25, SR));
    await expect.element(page.getByText('声の大きさの推移（直近60秒）')).toBeVisible();
    await expect.element(page.getByText(/30〜60秒前との比較が出ます/)).toBeVisible();
    await expect.poll(() => document.querySelector('.trend-line')?.getAttribute('d') ?? '').not.toBe('');
  });

  it('変えていなければ「声の揺れの範囲内」と言う', async () => {
    mockMonitorOk();
    await startApp();
    feed!(sine(1000, 50, 0.25, SR));
    await expect.element(page.getByText(/30〜60秒前と比べて、声の揺れの範囲内です/)).toBeVisible();
  });

  it('上げると、30〜60秒前との差を出す（基準は要らない。絶対値は出さない）', async () => {
    mockMonitorOk();
    await startApp();
    feed!(sine(1000, 45, 0.25, SR));
    feed!(sine(1000, 15, 0.5, SR));
    await expect.element(page.getByText(/30〜60秒前より \+6\.0 dB/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/-1[0-9]\.\d/);
  });
});

describe('ボリュームチェック — スマホで最初の画面に主要な表示とボタン（#29）', () => {
  // 実機のスマホはブラウザのバーが上下に入るので、375×667 のうち見えるのは 550px 前後
  const VISIBLE = 550;
  afterEach(async () => { await page.viewport(1280, 800); });

  it('開いた直後: 主役の表示と「基準を計測する」「停止」が 550px 以内', async () => {
    await page.viewport(375, 667);
    mockMonitorOk();
    await startApp();
    const bottom = (el: Element | null) => el!.getBoundingClientRect().bottom;
    await expect.element(page.getByRole('button', { name: '基準を計測する' })).toBeVisible();
    expect(bottom(document.querySelector('.state-title'))).toBeLessThanOrEqual(VISIBLE);
    expect(bottom(page.getByRole('button', { name: '基準を計測する' }).element())).toBeLessThanOrEqual(VISIBLE);
    expect(bottom(page.getByRole('button', { name: '停止' }).element())).toBeLessThanOrEqual(VISIBLE);
  });

  it('基準を取った後: 差の数字と「この場所を測る」が 550px 以内', async () => {
    await page.viewport(375, 667);
    mockMonitorOk();
    await startApp();
    await page.getByRole('button', { name: '基準を計測する' }).click();
    feed!(sine(1000, ACTIVE_WINDOW_SEC, 0.25, SR));
    await expect.poll(bigText).toMatch(/変化なし/);
    const bottom = (el: Element | null) => el!.getBoundingClientRect().bottom;
    expect(bottom(document.querySelector('.big'))).toBeLessThanOrEqual(VISIBLE);
    expect(bottom(page.getByRole('button', { name: 'この場所を測る' }).element())).toBeLessThanOrEqual(VISIBLE);
  });

  it('注記は消さずに「この数字について」に畳んである', async () => {
    mockMonitorOk();
    await startApp();
    const about = document.querySelector('details.about') as HTMLDetailsElement;
    expect(about).not.toBeNull();
    expect(about.open).toBe(false);
    expect(about.textContent).toContain('dB(A) ではありません');
    expect(about.textContent).toContain('使用中のマイク');
  });
});
