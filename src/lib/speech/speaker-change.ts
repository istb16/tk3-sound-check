/**
 * 話者の交代を見つける（#28 の候補4）。
 *
 * 声だけのフレームからケプストラム（MFCC の c1〜c12。c0 は大きさなので外す）を取り、
 * 直近の「声 2×N フレーム」を前半と後半に分けて、BIC（Chen & Gopalakrishnan 1998）で
 * 「1つのガウス分布で足りるか、2つに分けたほうが良いか」を比べる:
 *
 *   ΔBIC = N/2·log|Σ| − N₁/2·log|Σ₁| − N₂/2·log|Σ₂| − λ·P、  P = ½(d + d(d+1)/2)·log N
 *
 * ΔBIC > 0 が続けて `confirm` 回出たら「替わったようだ」と言う。言った後は後半だけを残して
 * 数え直す（同じ交代を二度言わない）。
 *
 * 自動で区切らない。知らせるだけ（空振りの害を小さくするため）。
 * 大きさ（c0）を外すので、フェーダーを動かしただけでは反応しない。
 */

import { fft, hammingWindow } from '../dsp/fft.ts';

const FRAME_SEC = 0.025;
const HOP_SEC = 0.01;
const MEL_BANDS = 24;
const CEPS = 12;
const MEL_LO_HZ = 100;
const MEL_HI_HZ = 7600;
/**
 * 声と数えるフレーム: 直近 10 秒の最大から何 dB 以内か。
 * 広いと残響の尾と暗騒音の混じったフレームが入り、その割合の揺れで同じ話者でも分布が動く
 * （25dB ではホールで 1 時間に数百回の空振り）。`validation/speaker-change.md`
 */
export const SPEAKER_RANGE_DB = 10;
const SPEECH_FLOOR_DBFS = -70;
const MAX_TRACK_SEC = 10;
/** 判定の間隔（声のフレーム数） */
const EVAL_EVERY = 50;

export interface SpeakerChangeOptions {
  /** 前後それぞれの声の長さ[秒] */
  windowSec?: number;
  /** BIC のペナルティの重み λ */
  lambda?: number;
  /** ΔBIC > 0 が何回続いたら言うか */
  confirm?: number;
  /** 声と数えるフレームの幅[dB]（直近 10 秒の最大から） */
  rangeDb?: number;
  /** 使うケプストラムの最初の次数（1 なら c1 から、2 なら傾きの c1 を外す） */
  firstCep?: number;
}

export const SPEAKER_WINDOW_SEC = 4;
export const SPEAKER_LAMBDA = 3;
export const SPEAKER_CONFIRM = 1;
export const SPEAKER_FIRST_CEP = 1;

const toMel = (f: number) => 2595 * Math.log10(1 + f / 700);
const fromMel = (m: number) => 700 * (10 ** (m / 2595) - 1);

/** 対称な正定値行列の log|Σ|（コレスキー）。正定値でなければ null */
function logDet(cov: Float64Array, d: number): number | null {
  const l = new Float64Array(d * d);
  let sum = 0;
  for (let i = 0; i < d; i++) {
    for (let j = 0; j <= i; j++) {
      let s = cov[i * d + j];
      for (let k = 0; k < j; k++) s -= l[i * d + k] * l[j * d + k];
      if (i === j) {
        if (s <= 0) return null;
        l[i * d + i] = Math.sqrt(s);
        sum += Math.log(s);
      } else {
        l[i * d + j] = s / l[j * d + j];
      }
    }
  }
  return sum;
}

function covLogDet(rows: Float64Array[], from: number, to: number, d: number): number | null {
  const n = to - from;
  const mean = new Float64Array(d);
  for (let r = from; r < to; r++) for (let i = 0; i < d; i++) mean[i] += rows[r][i];
  for (let i = 0; i < d; i++) mean[i] /= n;
  const cov = new Float64Array(d * d);
  for (let r = from; r < to; r++) {
    const x = rows[r];
    for (let i = 0; i < d; i++) {
      const a = x[i] - mean[i];
      for (let j = 0; j <= i; j++) cov[i * d + j] += a * (x[j] - mean[j]);
    }
  }
  for (let i = 0; i < d; i++) for (let j = 0; j <= i; j++) {
    cov[i * d + j] /= n;
    cov[j * d + i] = cov[i * d + j];
  }
  return logDet(cov, d);
}

/** 前後の声の窓の ΔBIC。大きいほど「別の話者」 */
export function deltaBic(rows: Float64Array[], split: number, lambda: number): number | null {
  const d = rows[0].length;
  const n = rows.length;
  const all = covLogDet(rows, 0, n, d);
  const a = covLogDet(rows, 0, split, d);
  const b = covLogDet(rows, split, n, d);
  if (all === null || a === null || b === null) return null;
  const p = 0.5 * (d + (d * (d + 1)) / 2) * Math.log(n);
  return (n / 2) * all - (split / 2) * a - ((n - split) / 2) * b - lambda * p;
}

export class SpeakerChangeDetector {
  private readonly frameLen: number;
  private readonly hop: number;
  private readonly fftSize: number;
  private readonly win: Float32Array;
  private readonly melW: Float32Array[];
  private readonly dct: Float64Array[];
  private readonly n: number;
  private readonly lambda: number;
  private readonly confirm: number;
  private readonly hopSec: number;
  private readonly rangeDb: number;
  private readonly firstCep: number;

  private pending = new Float32Array(0);
  private energies: number[] = [];
  private rows: Float64Array[] = [];
  /** 各行（声のフレーム）の時刻[秒] */
  private rowTimes: number[] = [];
  private sinceEval = 0;
  private streak = 0;
  private framesSeen = 0;
  /** 言った交代の時刻[秒]（入力の頭から） */
  readonly changes: number[] = [];
  /**
   * 交代が起きたと見られる時刻[秒]。後半の最初の声のフレーム。`changes` と同じ順序。
   * 言うのは十数秒後なので、区切るときはここまで戻る
   */
  readonly changeStarts: number[] = [];
  /** 直近の ΔBIC（表示・検証用） */
  lastDeltaBic: number | null = null;

  constructor(sampleRate: number, opts: SpeakerChangeOptions = {}) {
    this.frameLen = Math.round(sampleRate * FRAME_SEC);
    this.hop = Math.round(sampleRate * HOP_SEC);
    this.hopSec = this.hop / sampleRate;
    this.fftSize = 1 << Math.ceil(Math.log2(this.frameLen));
    this.win = hammingWindow(this.frameLen);
    this.n = Math.round((opts.windowSec ?? SPEAKER_WINDOW_SEC) / HOP_SEC);
    this.lambda = opts.lambda ?? SPEAKER_LAMBDA;
    this.confirm = opts.confirm ?? SPEAKER_CONFIRM;
    this.rangeDb = opts.rangeDb ?? SPEAKER_RANGE_DB;
    this.firstCep = opts.firstCep ?? SPEAKER_FIRST_CEP;

    const bins = this.fftSize / 2 + 1;
    const hi = Math.min(MEL_HI_HZ, sampleRate / 2 - 100);
    const edges = Array.from({ length: MEL_BANDS + 2 }, (_, i) =>
      fromMel(toMel(MEL_LO_HZ) + ((toMel(hi) - toMel(MEL_LO_HZ)) * i) / (MEL_BANDS + 1)));
    this.melW = [];
    for (let m = 0; m < MEL_BANDS; m++) {
      const w = new Float32Array(bins);
      for (let k = 0; k < bins; k++) {
        const f = (k * sampleRate) / this.fftSize;
        if (f > edges[m] && f < edges[m + 2]) {
          w[k] = f <= edges[m + 1]
            ? (f - edges[m]) / (edges[m + 1] - edges[m])
            : (edges[m + 2] - f) / (edges[m + 2] - edges[m + 1]);
        }
      }
      this.melW.push(w);
    }
    this.dct = [];
    for (let c = this.firstCep; c <= CEPS; c++) {
      const row = new Float64Array(MEL_BANDS);
      for (let m = 0; m < MEL_BANDS; m++) row[m] = Math.cos((Math.PI * c * (m + 0.5)) / MEL_BANDS);
      this.dct.push(row);
    }
  }

  push(chunk: Float32Array): void {
    const buf = new Float32Array(this.pending.length + chunk.length);
    buf.set(this.pending);
    buf.set(chunk, this.pending.length);
    let off = 0;
    while (off + this.frameLen <= buf.length) {
      this.frame(buf, off);
      off += this.hop;
    }
    this.pending = buf.slice(off);
  }

  private frame(buf: Float32Array, off: number): void {
    this.framesSeen++;
    const re = new Float32Array(this.fftSize);
    const im = new Float32Array(this.fftSize);
    let e = 0;
    for (let i = 0; i < this.frameLen; i++) {
      const v = buf[off + i];
      e += v * v;
      re[i] = v * this.win[i];
    }
    const db = 10 * Math.log10(e / this.frameLen + 1e-20);
    this.energies.push(db);
    const keep = Math.round(MAX_TRACK_SEC / HOP_SEC);
    if (this.energies.length > keep) this.energies.shift();
    let max = -Infinity;
    for (const x of this.energies) if (x > max) max = x;
    if (db < SPEECH_FLOOR_DBFS || db < max - this.rangeDb) return;

    fft(re, im);
    const bins = this.fftSize / 2 + 1;
    const logMel = new Float64Array(MEL_BANDS);
    for (let m = 0; m < MEL_BANDS; m++) {
      const w = this.melW[m];
      let s = 0;
      for (let k = 0; k < bins; k++) if (w[k] > 0) s += w[k] * (re[k] * re[k] + im[k] * im[k]);
      logMel[m] = Math.log(s + 1e-12);
    }
    const row = new Float64Array(this.dct.length);
    for (let c = 0; c < this.dct.length; c++) {
      let s = 0;
      for (let m = 0; m < MEL_BANDS; m++) s += this.dct[c][m] * logMel[m];
      row[c] = s;
    }
    this.rows.push(row);
    this.rowTimes.push((this.framesSeen - 1) * this.hopSec);
    if (this.rows.length > 2 * this.n) { this.rows.shift(); this.rowTimes.shift(); }
    if (++this.sinceEval >= EVAL_EVERY && this.rows.length === 2 * this.n) {
      this.sinceEval = 0;
      this.evaluate();
    }
  }

  private evaluate(): void {
    const d = deltaBic(this.rows, this.n, this.lambda);
    this.lastDeltaBic = d;
    if (d !== null && d > 0) this.streak++;
    else this.streak = 0;
    if (this.streak >= this.confirm) {
      this.changes.push(this.framesSeen * this.hopSec);
      this.changeStarts.push(this.rowTimes[this.n]);
      // 後半（新しい話者らしい側）だけ残して数え直す
      this.rows = this.rows.slice(this.n);
      this.rowTimes = this.rowTimes.slice(this.n);
      this.streak = 0;
    }
  }
}
