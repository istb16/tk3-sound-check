/**
 * ラウドネス（ITU-R BS.1770）とラウドネスレンジ（EBU Tech 3342）。DOM非依存。
 *
 * - K特性: BS.1770 の前置フィルタ（頭部の影響を模した高域シェルフ）と RLB（低域カット）の
 *   縦続接続。係数は 48kHz の表ではなく、アナログの原型から任意のサンプルレートへ
 *   求め直す（libebur128 と同じ式）。スマホは 44.1kHz・48kHz のどちらも返してくる。
 * - 短時間ラウドネス(short-term): 3秒窓。100ms ごとに更新する（Tech 3342 の「10Hz 以上」）。
 * - LRA: 短時間ラウドネスに絶対ゲート −70 LUFS、相対ゲート −20 LU を掛け、
 *   10〜95 パーセンタイルの幅を取る。
 *
 * **ここでの LUFS はデジタルのフルスケール基準で、会場の音圧ではない。** マイクの感度が
 * 分からないので絶対値には意味が無い。意味を持つのは同じ端末で測った値どうしの差
 * （LU）と、分布の幅（LRA）だけである。絶対ゲート −70 LUFS も、ここでは「デジタルの
 * ほぼ無音を数えない」以上の意味を持たない。
 */

import { BiquadCascade, type Biquad } from './biquad.ts';
import { FrameSplitter } from '../stream/frames.ts';
import { percentileSorted } from './stats.ts';

/** BS.1770 のラウドネスのオフセット（K特性の 997Hz での利得を打ち消す） */
const LOUDNESS_OFFSET = -0.691;

/** 下限。完全な無音で -Infinity を出さないため */
export const LOUDNESS_FLOOR = -120;

/** 短時間ラウドネスの窓[秒] */
export const SHORT_TERM_SEC = 3;
/** 更新間隔[秒]（100ms。Tech 3342 は 10Hz 以上を求める） */
export const BLOCK_SEC = 0.1;
/** 窓に入るブロック数 */
export const SHORT_TERM_BLOCKS = Math.round(SHORT_TERM_SEC / BLOCK_SEC);
/** 瞬時ラウドネス(momentary)の窓[秒]（BS.1770 / EBU Tech 3341 の 400ms） */
export const MOMENTARY_SEC = 0.4;
/** 瞬時ラウドネスの窓に入るブロック数 */
export const MOMENTARY_BLOCKS = Math.round(MOMENTARY_SEC / BLOCK_SEC);

/** LRA の絶対ゲート[LUFS] */
export const LRA_ABSOLUTE_GATE = -70;
/** LRA の相対ゲート[LU]。絶対ゲートを通った値の平均（エネルギー平均）からこれだけ下 */
export const LRA_RELATIVE_GATE = -20;

/** BS.1770 の K特性を、指定のサンプルレート用の2段の biquad として返す */
export function kWeightingSections(sampleRate: number): [Biquad, Biquad] {
  // 前置フィルタ（高域シェルフ）
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / sampleRate);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  const pre: Biquad = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };

  // RLB（2次のハイパス）
  const f1 = 38.13547087602444;
  const Q1 = 0.5003270373238773;
  const K1 = Math.tan((Math.PI * f1) / sampleRate);
  const d = 1 + K1 / Q1 + K1 * K1;
  const rlb: Biquad = {
    b0: 1, b1: -2, b2: 1,
    a1: (2 * (K1 * K1 - 1)) / d,
    a2: (1 - K1 / Q1 + K1 * K1) / d,
  };
  return [pre, rlb];
}

/** K特性のフィルタ。状態を持つのでチャンクをまたいで流せる */
export class KWeightingFilter extends BiquadCascade {
  constructor(sampleRate: number) {
    super(kWeightingSections(sampleRate));
  }
}

/** 平均二乗（K特性後）→ ラウドネス[LUFS]（モノラル） */
export function loudnessOf(meanSquare: number): number {
  return meanSquare > 0 ? LOUDNESS_OFFSET + 10 * Math.log10(meanSquare) : LOUDNESS_FLOOR;
}

/** ラウドネス → 平均二乗。エネルギーで平均するときに使う */
function powerOf(lufs: number): number {
  return Math.pow(10, (lufs - LOUDNESS_OFFSET) / 10);
}

/**
 * 短時間ラウドネスの値の列からラウドネスレンジ[LU]を求める（EBU Tech 3342）。
 * 値が無い（すべてゲートで落ちた）なら null。
 */
export function loudnessRange(shortTerm: readonly number[]): number | null {
  const gated = gateForRange(shortTerm);
  if (gated.length === 0) return null;
  return percentileSorted(gated, 0.95) - percentileSorted(gated, 0.1);
}

/**
 * LRA と同じ2段のゲートを通した値を、小さい順に並べて返す。分布を見せる側も
 * 同じ値を使う（LRA と分布の図が別の母集団になると、図の幅と数字が食い違う）。
 */
export function gateForRange(shortTerm: readonly number[]): number[] {
  const abs = shortTerm.filter((v) => v > LRA_ABSOLUTE_GATE);
  if (abs.length === 0) return [];
  const mean = loudnessOfPowers(abs.map(powerOf));
  const rel = mean + LRA_RELATIVE_GATE;
  return abs.filter((v) => v > rel).sort((a, b) => a - b);
}

/** パワーの平均をラウドネスに直す */
function loudnessOfPowers(powers: readonly number[]): number {
  const m = powers.reduce((a, b) => a + b, 0) / powers.length;
  return loudnessOf(m);
}

/**
 * 終わりの無い流れから、100ms ごとに短時間ラウドネスとそのブロックのサンプルピークを出す。
 *
 * ピークは K特性の前の波形で取る（入力段が何に当たっているかの話で、聞こえ方の重みは
 * 要らない——ボリュームチェックと同じ理屈）。
 */
export class ShortTermLoudness {
  private readonly filter: KWeightingFilter;
  private readonly framer: FrameSplitter;
  private sum = 0;
  private peak = 0;
  /** 直近ブロックの平均二乗（リング） */
  private readonly blocks = new Float64Array(SHORT_TERM_BLOCKS);
  private filled = 0;
  private head = 0;

  constructor(sampleRate: number) {
    this.filter = new KWeightingFilter(sampleRate);
    this.framer = new FrameSplitter(sampleRate * BLOCK_SEC);
  }

  /**
   * チャンクを流し込む。ブロックが完成するたびに `onBlock` を呼ぶ。
   * `shortTerm` は窓が3秒ぶん埋まるまで null。
   */
  push(
    chunk: Float32Array,
    onBlock: (b: { shortTerm: number | null; momentary: number | null; peak: number }) => void,
  ): boolean {
    const w = this.filter.process(chunk);
    return this.framer.push(chunk, (offset, length, completed) => {
      for (let i = offset; i < offset + length; i++) {
        this.sum += w[i] * w[i];
        const a = Math.abs(chunk[i]);
        if (a > this.peak) this.peak = a;
      }
      if (!completed) return;
      const ms = this.sum / this.framer.frameSize;
      this.blocks[this.head] = ms;
      this.head = (this.head + 1) % SHORT_TERM_BLOCKS;
      if (this.filled < SHORT_TERM_BLOCKS) this.filled++;
      let shortTerm: number | null = null;
      if (this.filled === SHORT_TERM_BLOCKS) {
        let s = 0;
        for (let i = 0; i < SHORT_TERM_BLOCKS; i++) s += this.blocks[i];
        shortTerm = loudnessOf(s / SHORT_TERM_BLOCKS);
      }
      let momentary: number | null = null;
      if (this.filled >= MOMENTARY_BLOCKS) {
        let s = 0;
        for (let k = 1; k <= MOMENTARY_BLOCKS; k++) {
          s += this.blocks[(this.head - k + SHORT_TERM_BLOCKS) % SHORT_TERM_BLOCKS];
        }
        momentary = loudnessOf(s / MOMENTARY_BLOCKS);
      }
      onBlock({ shortTerm, momentary, peak: this.peak });
      this.sum = 0;
      this.peak = 0;
    });
  }
}
