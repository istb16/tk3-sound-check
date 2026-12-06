import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { page } from 'vitest/browser';

// vi.mock はホイストされるため、他のインポートより先に実行される
vi.mock('../../lib/audio/capture.ts', () => ({
  startMonitor: vi.fn(),
}));

import BalanceCheck from './BalanceCheck.svelte';
import { startMonitor } from '../../lib/audio/capture.ts';
import { swayingTalk } from '../../test-support/signals.ts';
import { BiquadCascade, type Biquad } from '../../lib/dsp/biquad.ts';
import { CAPTURE_SPEECH_SEC } from './balance.ts';

/**
 * バランスチェックのUI。マイクはモックし、話し声の代用を流し込む。
 *
 * 推定そのものは balance.test.ts と validation/balance-live.ts が見る。ここで見るのは、
 * 2つの手順（基準 → 客席）で取り込みが進むこと、違いがある帯域を EQ の操作として
 * 言うこと、違いが無ければ無いと言うこと、判定に使わない帯域の断りを出すこと。
 */

const SR = 16000;

let app: Record<string, unknown> | null = null;
let feed: ((chunk: Float32Array) => void) | null = null;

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

function feedAll(samples: Float32Array): void {
  for (let off = 0; off < samples.length; off += SR / 10) {
    feed!(samples.subarray(off, Math.min(off + SR / 10, samples.length)));
  }
}

const talk = (seed: number): Float32Array => swayingTalk(CAPTURE_SPEECH_SEC * 2, SR, seed);

async function startListening(): Promise<void> {
  vi.mocked(startMonitor).mockImplementation(async (onChunk) => {
    feed = onChunk;
    return { stop: vi.fn(), sampleRate: SR, deviceLabel: 'テスト用マイク', autoGainControl: false };
  });
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(BalanceCheck, { target, props: { lang: 'ja' } });
  await vi.waitFor(() => { if (!feed) throw new Error('not started'); });
}

beforeEach(() => {
  document.body.innerHTML = '';
  feed = null;
  vi.clearAllMocks();
});

afterEach(() => {
  if (app) { unmount(app); app = null; }
  document.body.innerHTML = '';
});

describe('バランスチェック', () => {
  it('開いたらそのまま聞き始め、基準を取る手順から出す', async () => {
    await startListening();
    await expect.element(page.getByText('1. ステージ近くで基準を取る')).toBeVisible();
    await expect.element(page.getByRole('button', { name: '基準を取る' })).toBeVisible();
    await expect.element(page.getByText('基準を取ると、ここに客席との違いが出ます。')).toBeVisible();
  });

  it('取り込み中は残りを声の秒数で出し、終わると基準を取ったと言う', async () => {
    await startListening();
    await page.getByRole('button', { name: '基準を取る' }).click();
    feedAll(talk(1).subarray(0, SR * 10));
    await expect.element(page.getByText(/声 あと \d+ 秒（話していない間は減りません）/)).toBeVisible();
    feedAll(talk(2));
    await expect.element(page.getByText('基準を取りました。')).toBeVisible();
  });

  it('客席だけ中音が強ければ、1k 帯を下げれば近づくと言う', async () => {
    await startListening();
    await page.getByRole('button', { name: '基準を取る' }).click();
    feedAll(talk(3));
    await page.getByRole('button', { name: 'ここで測る' }).click();
    feedAll(new BiquadCascade([peaking(1000, 9)]).process(talk(4)));

    await expect.element(page.getByText(/^1k帯が \+[\d.]+ dB：客席では中音が強い$/)).toBeVisible();
    await expect.element(page.getByText('1k帯を下げると基準に近づきます')).toBeVisible();
    await expect.element(page.getByText(/125帯と8k帯は話し方やマイクとの距離で動きやすい/)).toBeVisible();
  });

  it('鳴り方が同じなら、違いは下限の内だと言う', async () => {
    await startListening();
    await page.getByRole('button', { name: '基準を取る' }).click();
    feedAll(talk(5));
    await page.getByRole('button', { name: 'ここで測る' }).click();
    feedAll(talk(6));
    await expect.element(page.getByText('250〜4k帯の違いはすべて ±3.5 dB 以内です。')).toBeVisible();
  });

  it('基準が無くても客席で測れ、標準的な話し声との比較だけを参考として出す', async () => {
    await startListening();
    await page.getByRole('button', { name: 'ここで測る' }).click();
    feedAll(talk(7));
    await expect.element(page.getByText('標準的な話し声の形との違い（参考）')).toBeVisible();
    await expect.element(page.getByText('基準を取ると、ここに客席との違いが出ます。')).toBeVisible();
  });
});
