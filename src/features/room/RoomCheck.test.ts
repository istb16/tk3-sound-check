import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { page } from 'vitest/browser';

// vi.mock はホイストされるため、他のインポートより先に実行される
vi.mock('../../lib/audio/capture.ts', () => ({
  startMonitor: vi.fn(),
}));

import RoomCheck from './RoomCheck.svelte';
import { startMonitor } from '../../lib/audio/capture.ts';
import { decayingTalk, pinkNoise } from '../../test-support/signals.ts';
import { BiquadCascade, type Biquad } from '../../lib/dsp/biquad.ts';
import { ROOM_WINDOW_SEC } from './room.ts';

/**
 * ルームチェックのUI。マイクはモックし、既知の残響時間で減衰する音を流し込む。
 *
 * 推定そのものは room.test.ts と validation/room-live.ts が見る。ここで見るのは、
 * 窓が埋まるまでは参考値として出すこと、確定したら目安に対する評価と直し方を
 * 出すこと、広さの選択が目安と評価に効き、覚えておかれること、の3つ。
 */

// 60秒の窓を何本も流すので、軽く 16kHz で流す（推定はサンプルレートによらない）
const SR = 16000;

let app: Record<string, unknown> | null = null;
let feed: ((chunk: Float32Array) => void) | null = null;

function mountApp(lang: 'ja' | 'en' = 'ja'): void {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(RoomCheck, { target, props: { lang } });
}

function mockMonitorOk(): void {
  vi.mocked(startMonitor).mockImplementation(async (onChunk) => {
    feed = onChunk;
    return { stop: vi.fn(), sampleRate: SR, deviceLabel: 'テスト用マイク', autoGainControl: false };
  });
}

/** 0.1秒ずつ流す */
function feedAll(samples: Float32Array): void {
  const chunk = SR / 10;
  for (let off = 0; off < samples.length; off += chunk) {
    feed!(samples.subarray(off, Math.min(off + chunk, samples.length)));
  }
}

const bigTexts = (): string[] =>
  [...document.querySelectorAll('.big')].map((el) => el.textContent?.trim() ?? '');

async function startListening(): Promise<void> {
  mockMonitorOk();
  mountApp();
  await vi.waitFor(() => { if (!feed) throw new Error('not started'); });
}

beforeEach(() => {
  document.body.innerHTML = '';
  feed = null;
  localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) { unmount(app); app = null; }
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('ルームチェック', () => {
  it('開いたらそのまま聞き始め、窓が埋まるまでは参考値と断る', async () => {
    await startListening();
    feedAll(decayingTalk(20, SR, 0.8, 1));
    await expect.element(page.getByText(/秒聞くと確定します。それまでの値は参考値です/)).toBeVisible();
    // 参考値の間は評価（目安どおり 等）を出さない
    expect(document.querySelector('.rating')).toBeNull();
  });

  it('確定したら残響時間と目安に対する評価を出す', async () => {
    await startListening();
    feedAll(decayingTalk(ROOM_WINDOW_SEC + 4, SR, 0.8, 2, { snrDb: 35 }));
    await expect.poll(() => bigTexts()[0]).toMatch(/^0\.[789]秒$/);
    await expect.element(page.getByText('目安どおり')).toBeVisible();
    await expect.element(page.getByText(/目安 0\.8 秒（講義室・小ホール・在室時、DIN 18041）/)).toBeVisible();
    await expect.element(page.getByText('響きも騒音も、話し声を届けるうえで問題のない範囲です。')).toBeVisible();
  });

  it('響きが長ければ、響きの直し方を出す', async () => {
    await startListening();
    feedAll(decayingTalk(ROOM_WINDOW_SEC + 4, SR, 1.6, 3, { snrDb: 40 }));
    await expect.element(page.getByText('響きすぎ')).toBeVisible();
    await expect.element(page.getByText(/スピーカーを客席に向け/)).toBeVisible();
    expect(document.body.textContent).not.toContain('止められる騒音源を止める');
  });

  it('騒音が大きければ、騒音の直し方を出す', async () => {
    await startListening();
    feedAll(decayingTalk(ROOM_WINDOW_SEC + 4, SR, 0.5, 5, { snrDb: 12 }));
    await expect.element(page.getByText('騒音が大きい')).toBeVisible();
    await expect.element(page.getByText(/止められる騒音源を止める/)).toBeVisible();
  });

  it('暗騒音が大きく残響を確定できなければ、残響は参考値に留め、直し方を出さない', async () => {
    // 暗騒音が声の 20dB 下より大きいと、減衰が 20dB 落ちきる前に床に沈む
    await startListening();
    feedAll(decayingTalk(ROOM_WINDOW_SEC + 4, SR, 1.6, 3, { snrDb: 24 }));
    await expect.element(page.getByText(/参考値。響きが減りきる前に/)).toBeVisible();
    expect(document.body.textContent).not.toContain('スピーカーを客席に向け');
  });

  it('広さを選ぶと目安と評価が変わり、選んだ広さは覚えておく', async () => {
    await startListening();
    // 講義室の目安 0.79秒には収まり、会議室の目安 0.6秒の 1.2倍は超える
    feedAll(decayingTalk(ROOM_WINDOW_SEC + 4, SR, 0.78, 4, { snrDb: 35 }));
    await expect.element(page.getByText('目安どおり')).toBeVisible();

    await page.getByRole('radio', { name: '会議室・教室' }).click();
    await expect.element(page.getByText(/目安 0\.6 秒（会議室・教室/)).toBeVisible();
    await expect.element(page.getByText('響きが長め')).toBeVisible();
    expect(localStorage.getItem('room-size')).toBe('small');
  });
});

describe('ルームチェック — 帯域ごとの声と暗騒音の比', () => {
  function lowpass(f0: number): Biquad {
    const w = (2 * Math.PI * f0) / SR;
    const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
    const c = Math.cos(w);
    const a0 = 1 + alpha;
    return { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - alpha) / a0 };
  }

  it('低い唸りが声を覆っている帯域を名指しし、低い音の騒音源を探すよう言う', async () => {
    await startListening();
    const talk = decayingTalk(ROOM_WINDOW_SEC + 4, SR, 0.6, 3);
    const hum = new BiquadCascade([lowpass(200), lowpass(200), lowpass(200)]).process(pinkNoise(talk.length, 0.02, 11));
    feedAll(talk.map((v, i) => v + hum[i]));
    await expect.element(page.getByText('帯域ごとの声と暗騒音の比')).toBeVisible();
    await expect.element(page.getByText(/125帯で暗騒音が声に近い/)).toBeVisible();
    expect(document.body.textContent).toContain('低い音の騒音源');
    expect(document.body.textContent).not.toMatch(/(1k|2k|4k)帯で暗騒音が声に近い/);
  });

  it('窓が埋まるまでは帯域の名指しをしない（参考値で騒音源を探させない）', async () => {
    await startListening();
    const talk = decayingTalk(20, SR, 0.6, 3);
    const hum = new BiquadCascade([lowpass(200), lowpass(200), lowpass(200)]).process(pinkNoise(talk.length, 0.02, 11));
    feedAll(talk.map((v, i) => v + hum[i]));
    await expect.element(page.getByText('帯域ごとの声と暗騒音の比')).toBeVisible();
    expect(document.body.textContent).not.toContain('暗騒音が声に近い');
  });
});
