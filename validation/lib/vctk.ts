/**
 * 実音声の素材（VCTK、fixtures/vctk/）を読む道具。会場側の検証スクリプトが共有する。
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`。git 管理外。
 *
 * **話者の分け方を1か所に置く。** 調整用の6話者で定数を決め、確認用の6話者は決めた後に
 * 一度だけ測る——スクリプトごとに別の分け方を書くと、どれかが黙って in-sample になる。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { decodeWav } from './wav.ts';
import { makeRng } from './rng.ts';
import { ROOT } from './paths.ts';

export const VCTK_DIR = resolve(ROOT, 'fixtures', 'vctk');
/** 素材のサンプルレート */
export const VCTK_SR = 16000;

/** 定数を決めるのに使う話者 */
export const TUNE_SPEAKERS = ['p234', 'p237', 'p245', 'p248', 'p263', 'p272'] as const;
/** 定数を決めた後に一度だけ測る話者 */
export const HOLDOUT_SPEAKERS = ['p241', 'p251', 'p260', 'p281', 'p299', 'p305'] as const;

/** 素材が無ければ取り方を出して終わる */
export function requireVctk(): void {
  if (existsSync(VCTK_DIR) && readdirSync(VCTK_DIR).length > 0) return;
  console.error(`素材がありません: ${VCTK_DIR}`);
  console.error('npm run fetch-corpus -- --source=vctk-files --limit=90');
  process.exit(1);
}

/** 1ファイルを読む。サンプルレートが違えば止める（混ぜると全部の数字がずれる） */
export function loadVctk(file: string): Float32Array {
  const path = resolve(VCTK_DIR, file);
  const b = readFileSync(path);
  const w = decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  if (w.sampleRate !== VCTK_SR) throw new Error(`${path}: ${w.sampleRate}Hz`);
  return w.samples;
}

/** 話者のファイル名（並びは固定） */
export function speakerFiles(spk: string): string[] {
  const files = readdirSync(VCTK_DIR).filter((f) => f.startsWith(`vctk-files-${spk}-`)).sort();
  if (files.length === 0) throw new Error(`素材がありません: ${spk}`);
  return files;
}

/** 前後の無音を落とす（20ms ごとのレベルがピークの 3% 未満の端を削る）。間はこちらで決めた長さを挟むため */
export function trimSilence(x: Float32Array): Float32Array {
  const win = 320;
  const lv: number[] = [];
  let peak = 0;
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += x[j] * x[j];
    const r = Math.sqrt(s / win);
    lv.push(r);
    if (r > peak) peak = r;
  }
  let a = 0;
  let b = lv.length - 1;
  while (a < b && lv[a] < peak * 0.03) a++;
  while (b > a && lv[b] < peak * 0.03) b--;
  return x.slice(a * win, (b + 1) * win);
}

/**
 * 文を間を空けて並べ、`seconds` 秒にする。足りなければファイルを頭から繰り返す。
 * 間は 0.3 秒 + 一様乱数 × `gapRangeSec` 秒。レベルには触れない（録ったままの揺れを残す）。
 */
export function joinUtterances(
  files: readonly string[], seconds: number, seed: number,
  { trim = true, gapRangeSec = 1.2 }: { trim?: boolean; gapRangeSec?: number } = {},
): Float32Array {
  const rng = makeRng(seed);
  const parts: Float32Array[] = [];
  let n = 0;
  let k = 0;
  while (n < seconds * VCTK_SR) {
    const raw = loadVctk(files[k++ % files.length]);
    const u = trim ? trimSilence(raw) : raw;
    parts.push(u);
    n += u.length;
    const gap = new Float32Array(Math.round((0.3 + rng() * gapRangeSec) * VCTK_SR));
    parts.push(gap);
    n += gap.length;
  }
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.subarray(0, seconds * VCTK_SR);
}
