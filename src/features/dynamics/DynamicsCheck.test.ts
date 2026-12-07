import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { page } from 'vitest/browser';

vi.mock('../../lib/audio/capture.ts', () => ({
  startMonitor: vi.fn(),
}));

/**
 * 話者の交代の検出器は差し替える（検出そのものは speaker-change.test.ts と
 * validation/speaker-change.ts が見る）。`speakerAt` を入れると、次に声が来たときに
 * 「その時刻[秒]で替わった」と言う
 */
const fakeSpeaker = vi.hoisted(() => ({ at: null as number | null }));
vi.mock('../../lib/speech/speaker-change.ts', () => ({
  SpeakerChangeDetector: class {
    changes: number[] = [];
    changeStarts: number[] = [];
    push(): void {
      if (fakeSpeaker.at !== null) {
        this.changes.push(fakeSpeaker.at + 12);
        this.changeStarts.push(fakeSpeaker.at);
        fakeSpeaker.at = null;
      }
    }
  },
}));

import DynamicsCheck from './DynamicsCheck.svelte';
import { startMonitor } from '../../lib/audio/capture.ts';
import { swayingTalk } from '../../test-support/signals.ts';
import { MIN_SECTION_SEC } from './dynamics.ts';

/**
 * ダイナミクスチェックのUI。マイクはモックし、話し声の代用を流し込む。
 *
 * 数値そのものは dynamics.test.ts と validation/dynamics-live.ts が見る。ここで見るのは、
 * 声が足りない間は数値を出さないこと、区切ると区間が比較されること、差が下限未満なら
 * 差があるとは言わないこと、絶対値（LUFS）を出さないこと。
 */

const SR = 16000;
let app: Record<string, unknown> | null = null;
let feed: ((chunk: Float32Array) => void) | null = null;
const stopSpy = vi.fn();

function feedAll(x: Float32Array): void {
  for (let i = 0; i < x.length; i += SR / 10) feed!(x.subarray(i, Math.min(x.length, i + SR / 10)));
}

const talk = (seed: number, gainDb = 0) =>
  swayingTalk(MIN_SECTION_SEC * 1.4, SR, seed, { gain: Math.pow(10, gainDb / 20) });

async function startListening(): Promise<void> {
  vi.mocked(startMonitor).mockImplementation(async (onChunk) => {
    feed = onChunk;
    return { stop: stopSpy, sampleRate: SR, deviceLabel: 'テスト用マイク', autoGainControl: false };
  });
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(DynamicsCheck, { target, props: { lang: 'ja' } });
  await vi.waitFor(() => { if (!feed) throw new Error('not started'); });
}

beforeEach(() => { document.body.innerHTML = ''; feed = null; fakeSpeaker.at = null; vi.clearAllMocks(); });
afterEach(() => { if (app) { unmount(app); app = null; } document.body.innerHTML = ''; });

describe('ダイナミクスチェック — 画面', () => {
  it('開いたらそのまま聞き始め、声が足りない間は残り秒数だけを出す', async () => {
    await startListening();
    feedAll(swayingTalk(10, SR, 1));
    await expect.element(page.getByText(/数値が出るまで 声 あと/)).toBeVisible();
    // 数値の欄はまだ出さない（ラベル自体は畳んだ注記の中にある）
    expect(document.querySelector('.stats')).toBeNull();
  });

  it('声が揃うと揺れ・山・ピーク・閾値の目安を出す。LUFS の値そのものは出さない', async () => {
    await startListening();
    feedAll(talk(1));
    const stats = (): string => document.querySelector('.stats')?.textContent ?? '';
    await expect.poll(stats).toContain('文ごとの揺れ（LRA）');
    expect(stats()).toContain('声の山の高さ');
    await expect.element(page.getByText(/ふだんの声より \+\d/)).toBeVisible();
    await expect.element(page.getByText(/上位 30% の時間に掛かる/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/LUFS/);
  });

  it('区切ると区間が並び、話者の大きさの差が下限を超えれば差を言う', async () => {
    await startListening();
    feedAll(talk(1));
    await page.getByRole('button', { name: '区切って次の区間へ' }).click();
    feedAll(talk(2, -6));
    await expect.element(page.getByText(/いちばん大きい区間1と小さい区間2の差は/)).toBeVisible();
    const rows = [...document.querySelectorAll('.sec-row')].map((r) => r.textContent?.replace(/\s+/g, ' ') ?? '');
    expect(rows[0]).toContain('0.0 LU');
    expect(rows[1]).toMatch(/-[5-7]\.\d LU/);
  });

  it('同じ大きさなら差があるとは言わない', async () => {
    await startListening();
    feedAll(talk(1));
    await page.getByRole('button', { name: '区切って次の区間へ' }).click();
    feedAll(talk(2));
    await expect.element(page.getByText(/区間の間の大きさの差は ±2 LU 未満です/)).toBeVisible();
  });

  it('区間をすべて消すと区間1から始め直す', async () => {
    await startListening();
    feedAll(talk(1));
    await page.getByRole('button', { name: '区切って次の区間へ' }).click();
    feedAll(swayingTalk(5, SR, 3));
    await page.getByRole('button', { name: '区間をすべて消す' }).click();
    await expect.element(page.getByText('区間1（いま測っている区間）')).toBeVisible();
    expect(document.querySelector('.sec-table')).toBeNull();
  });

  it('感度の低いマイクでも、話していれば「声を拾っています」と出す（絶対値で切らない）', async () => {
    await startListening();
    // 声 -62 LUFS 前後（以前の -60 LUFS の切りでは「声を待っています」になった）
    feedAll(swayingTalk(8, SR, 4, { gain: 0.02 }));
    await expect.element(page.getByText('声を拾っています')).toBeVisible();
  });

  it('停止するとマイクを閉じる', async () => {
    await startListening();
    await page.getByRole('button', { name: '停止' }).click();
    expect(stopSpy).toHaveBeenCalled();
  });
});

describe('ダイナミクスチェック — 話者の交代（#28 の候補4）', () => {
  it('替わったようだと知らせ、押せば替わったところまで戻って区切る。自動では区切らない', async () => {
    await startListening();
    feedAll(talk(1));
    const at = talk(1).length / SR;
    fakeSpeaker.at = at;
    feedAll(talk(2, -6));
    await expect.element(page.getByText('話者が替わったようです')).toBeVisible();
    // 知らせただけでは区間は1つのまま
    expect(document.body.textContent).not.toContain('区間2');
    await page.getByRole('button', { name: '替わったところで区切る' }).click();
    await expect.element(page.getByText('話者が替わったようです')).not.toBeInTheDocument();
    // 戻って区切ったので、後の声は区間 2 に入っていて、どちらも数値が出ている
    await expect.element(page.getByText(/区間2（いま測っている区間）/)).toBeVisible();
    const stats = (): string => document.body.textContent ?? '';
    expect(stats()).not.toMatch(/数値が出るまで 声 あと/);
  });

  it('閉じれば知らせを消すだけで区切らない', async () => {
    await startListening();
    fakeSpeaker.at = 1;
    feedAll(talk(1));
    await expect.element(page.getByText('話者が替わったようです')).toBeVisible();
    await page.getByRole('button', { name: '閉じる' }).click();
    await expect.element(page.getByText('話者が替わったようです')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('区間2');
  });
});
