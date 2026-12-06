/**
 * バランスチェックの解析。会場で鳴っている声の長時間平均スペクトル（LTAS）を
 * オクターブバンドで取り、2か所の差と、標準的な話し声の形との差を出す。
 *
 * **主は2か所の差。** ステージ近く（スピーカーの前）で基準を取り、客席で測る。
 * 同じ端末どうしの差なので、スマホのマイクの周波数特性（機種ごとに違い、低音が
 * 弱いものが多い）は打ち消し合い、残るのは部屋と鳴らし方による色付けになる。
 * ボリュームチェックの「差なら正しい」と同じ理屈である。
 *
 * **標準的な話し声の形との差は参考。** 1か所で測れるが、マイクの特性と話者の
 * 声質がそのまま混ざる。
 *
 * どちらも**形**だけを比べる。客席は遠いぶん全体が小さいので、帯域ごとの差から
 * 全帯域の中央値を引いて、全体の大きさの違いを消す。
 *
 * DOM非依存。Node からそのまま呼べること。
 */

import { fft, hammingWindow } from '../../lib/dsp/fft.ts';
import { percentile } from '../../lib/dsp/stats.ts';
import { OCTAVE_LOWER_RATIO, OCTAVE_UPPER_RATIO } from '../../lib/dsp/octave.ts';

/**
 * 出すオクターブバンド[Hz]。サンプルレートで測れる上限までに絞る。
 *
 * **1/3オクターブにしなかった。** 同じ話者・別の内容の声30秒どうしで比べると、
 * 1/3オクターブでは何もしていないのに帯域が最大 6.6dB ずれ、4% の帯域が 3dB を
 * 超えた（VCTK 6話者）。話し声のスペクトルは内容（どの音素が多いか）で細かく揺れる。
 * オクターブにまとめると最大 2.5dB に収まる。グライコの細かさで指示を出しても、
 * その半分は話した内容の違いを指していることになる。
 *
 * 63Hz 帯は出さない。話し声にほとんど成分が無く、スマホのマイクも拾わない。
 */
export const BAND_CENTERS_HZ = [125, 250, 500, 1000, 2000, 4000, 8000] as const;

/**
 * 「違う」と言ってよいバンド[Hz]。**125 帯と 8k 帯は棒には出すが、判定には使わない。**
 *
 * 125 帯: 同じ話者でも、前半の文と後半の文（別の機会に録ったもの）で最大 7dB 動いた
 * （VCTK、`validation/balance-live.md`）。女声にはこの帯域の成分がほとんど無く、
 * 男声はマイクとの距離による低音の増え方（近接効果）で大きく変わる。基準を取った時と
 * 客席で測った時とで話者のマイクの持ち方が変われば、会場でも同じことが起きる。
 * 判定から外すと、何もしていないのに「違う」と言った帯域が 11% → 4% に減った。
 *
 * 8k 帯: 歯擦音（サ行）の多い文かどうかで動く帯域で、検証素材が 16kHz のため実測できて
 * いない。測れていないものは判定に使わない。
 *
 * 250〜4k は話し声の明瞭さを担う帯域で、PA の EQ で直したいのもほぼここである。
 */
export const CALLABLE_BANDS_HZ: readonly number[] = [250, 500, 1000, 2000, 4000];

/** 1回の取り込みで集める声の秒数。有音フレームで数える */
export const CAPTURE_SPEECH_SEC = 30;

/**
 * 帯域の差を「違う」と言う下限[dB]。
 *
 * 同じ場所・同じ話者でも、声30秒どうしのオクターブバンドの形は最大 2.5dB ずれる
 * （上の実測）。3dB と 3.5dB を調整用の6話者で比べ（`validation/balance-live.md`）、
 * 3.5dB にした。何もしていない帯域を「違う」と言った件数が 9 → 6 件に減り、
 * 色付けの見落としが 2 → 3 件に増えた。**空振りは見落としより重い**——直さなくて
 * よい帯域を EQ で触らせるほうが、会場の音を悪くする。
 *
 * オクターブで平均すると、6dB の色付けは 3〜5dB にしか見えない。見落とすのは
 * そういう浅い色付けで、9dB の色付けはほぼ捕まえる。
 */
export const CALL_DB = 3.5;

/**
 * 標準的な話し声の形との差を「違う」と言う下限[dB]。2か所の差より大きく取る。
 *
 * 1か所の測定にはマイクの特性と話者の声質が丸ごと混ざる。話者の違いだけで
 * オクターブバンドの形が数dB 動く（男女差は低音で特に大きい）ので、2か所の差と同じ
 * 3dB で言うと、声質を EQ の問題と言い違える。値の根拠は `validation/balance-live.md`。
 */
export const STANDARD_CALL_DB = 6;

/** 解析フレームの長さ[秒]。125Hz 帯（88〜177Hz）に FFT のビンが数本入る長さ */
const FRAME_SEC = 0.08;

/** 有音とみなす範囲。直近の大きいフレームから何 dB 下までを声と呼ぶか */
const ACTIVE_RANGE_DB = 20;
/** 有音の閾値を決める履歴の長さ[秒]（実時間） */
const GATE_HISTORY_SEC = 20;

/**
 * 標準的な話し声のスペクトル（1/3オクターブ、全体 65dB SPL）。
 *
 * Moore, Stone, Füllgrabe, Glasberg & Puria (2008), Ear and Hearing 29(6):907–922 の
 * 表2（会話音声の平均スペクトル。男女の話者の平均）。ここではオクターブにまとめて
 * 形だけを使う（絶対値は使わない）。
 */
const STANDARD_THIRD_OCTAVE_DB: Record<number, number> = {
  100: 39.8, 125: 43.9, 160: 49.3,
  200: 53.5, 250: 54.6, 315: 55.5,
  400: 56.2, 500: 57.0, 630: 56.1,
  800: 52.5, 1000: 48.8, 1250: 48.6,
  1600: 48.9, 2000: 47.2, 2500: 46.3,
  3150: 45.1, 4000: 41.9, 5000: 41.5,
  6300: 40.8, 8000: 40.0, 10000: 37.4,
};

/** オクターブを構成する3つの 1/3オクターブ */
const THIRDS_OF: Record<number, number[]> = {
  125: [100, 125, 160], 250: [200, 250, 315], 500: [400, 500, 630],
  1000: [800, 1000, 1250], 2000: [1600, 2000, 2500], 4000: [3150, 4000, 5000],
  8000: [6300, 8000, 10000],
};

/** 標準的な話し声のオクターブバンドレベル[dB]（形だけを使う） */
export function standardOctaveDb(centerHz: number): number {
  const p = THIRDS_OF[centerHz].reduce((s, f) => s + Math.pow(10, STANDARD_THIRD_OCTAVE_DB[f] / 10), 0);
  return 10 * Math.log10(p);
}

/** サンプルレートで測れるバンド。上端がナイキストを超えるものは出さない */
export function bandsFor(sampleRate: number): number[] {
  return BAND_CENTERS_HZ.filter((c) => c * OCTAVE_UPPER_RATIO <= sampleRate / 2);
}

/**
 * 形の差。`a − b` から全帯域の中央値を引く（全体の大きさの違いを消す）。
 *
 * 平均ではなく中央値なのは、1つの帯域だけ大きく違うとき（低音だけ持ち上がる等）に、
 * 平均だと他の帯域がそろって反対向きにずれて見えるからである。
 */
export function shapeDiff(a: readonly number[], b: readonly number[]): number[] {
  const d = a.map((v, i) => v - b[i]);
  const med = percentile([...d], 0.5);
  return d.map((v) => v - med);
}

export type CaptureKind = 'reference' | 'seat';

export interface BalanceState {
  /** 出すバンドの中心[Hz] */
  bands: number[];
  /** 取り込み中のもの。取り込んでいなければ null */
  capturing: CaptureKind | null;
  /** 取り込みの残り（声の秒数） */
  remainingSec: number;
  /** 基準（ステージ近く）の LTAS[dB]。取っていなければ null */
  referenceDb: number[] | null;
  /** 客席の LTAS[dB]。測っていなければ null */
  seatDb: number[] | null;
  /** 客席 − 基準 の形の差[dB]。両方そろっていなければ null */
  seatVsReference: number[] | null;
  /** 直近の取り込み（客席があれば客席、なければ基準）− 標準的な話し声 の形の差[dB] */
  vsStandard: number[] | null;
  /** 直近のフレームが有音だったか。取り込み中に声が来ているかを見せる */
  speaking: boolean;
}

export class BalanceMeter {
  readonly sampleRate: number;
  readonly bands: number[];
  private readonly frameSize: number;
  private readonly window: Float32Array;
  private readonly binRanges: [number, number][];
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly buf: Float32Array;
  private filled = 0;

  private readonly gateHistory: number[] = [];
  private readonly gateCapacity: number;
  private readonly captureFrames: number;

  private capturing: CaptureKind | null = null;
  private acc: number[] = [];
  private accFrames = 0;
  private referenceDb: number[] | null = null;
  private seatDb: number[] | null = null;
  private speaking = false;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.bands = bandsFor(sampleRate);
    let n = 1;
    while (n < FRAME_SEC * sampleRate) n <<= 1;
    this.frameSize = n;
    this.window = hammingWindow(n);
    this.re = new Float32Array(n);
    this.im = new Float32Array(n);
    this.buf = new Float32Array(n);
    this.binRanges = this.bands.map((c) => [
      Math.max(1, Math.ceil((c * OCTAVE_LOWER_RATIO * n) / sampleRate)),
      Math.min(n / 2, Math.floor((c * OCTAVE_UPPER_RATIO * n) / sampleRate)),
    ]);
    const frameSec = n / sampleRate;
    this.gateCapacity = Math.round(GATE_HISTORY_SEC / frameSec);
    this.captureFrames = Math.round(CAPTURE_SPEECH_SEC / frameSec);
  }

  /** 基準（ステージ近く）の取り込みを始める。押してからの声30秒ぶん */
  beginReference(): void { this.begin('reference'); }

  /** 客席の取り込みを始める。基準が無くても測れる（標準の形との比較だけ出る） */
  beginSeat(): void { this.begin('seat'); }

  /**
   * 前の解析器で取った基準と客席を引き継ぐ。**中断から再開すると解析器は作り直される**
   * ので、取った基準を画面の側が持ち、ここで渡し直す（ボリュームチェックと同じ約束）。
   * バンドの並びが違う（サンプルレートが変わった）ものは引き継がない。
   */
  adopt(saved: { referenceDb: number[] | null; seatDb: number[] | null }): void {
    const ok = (v: number[] | null) => v !== null && v.length === this.bands.length;
    this.referenceDb = ok(saved.referenceDb) ? saved.referenceDb : null;
    this.seatDb = ok(saved.seatDb) ? saved.seatDb : null;
  }

  /** 取り込みをやめる。途中のぶんは捨てる */
  cancel(): void { this.capturing = null; this.acc = []; this.accFrames = 0; }

  private begin(kind: CaptureKind): void {
    this.capturing = kind;
    this.acc = this.bands.map(() => 0);
    this.accFrames = 0;
  }

  /** チャンクを足す。フレームが1つ以上完成したら true */
  push(chunk: Float32Array): boolean {
    let done = false;
    let off = 0;
    while (off < chunk.length) {
      const take = Math.min(this.frameSize - this.filled, chunk.length - off);
      this.buf.set(chunk.subarray(off, off + take), this.filled);
      this.filled += take;
      off += take;
      if (this.filled === this.frameSize) {
        this.filled = 0;
        this.frame();
        done = true;
      }
    }
    return done;
  }

  private frame(): void {
    const n = this.frameSize;
    for (let i = 0; i < n; i++) { this.re[i] = this.buf[i] * this.window[i]; this.im[i] = 0; }
    fft(this.re, this.im);
    const powers = this.binRanges.map(([lo, hi]) => {
      let s = 0;
      for (let k = lo; k <= hi; k++) s += this.re[k] * this.re[k] + this.im[k] * this.im[k];
      return s;
    });
    const total = powers.reduce((a, b) => a + b, 0);
    const db = total > 0 ? 10 * Math.log10(total) : -200;

    this.gateHistory.push(db);
    if (this.gateHistory.length > this.gateCapacity) this.gateHistory.shift();
    const threshold = percentile([...this.gateHistory], 0.95) - ACTIVE_RANGE_DB;
    this.speaking = db >= threshold && total > 0;

    if (this.capturing === null || !this.speaking) return;
    for (let b = 0; b < powers.length; b++) this.acc[b] += powers[b];
    this.accFrames++;
    if (this.accFrames < this.captureFrames) return;

    const ltas = this.acc.map((p) => 10 * Math.log10(p / this.accFrames));
    if (this.capturing === 'reference') this.referenceDb = ltas;
    else this.seatDb = ltas;
    this.capturing = null;
    this.acc = [];
    this.accFrames = 0;
  }

  get state(): BalanceState {
    const latest = this.seatDb ?? this.referenceDb;
    const standard = this.bands.map(standardOctaveDb);
    return {
      bands: this.bands,
      capturing: this.capturing,
      remainingSec: this.capturing === null
        ? 0
        : ((this.captureFrames - this.accFrames) * this.frameSize) / this.sampleRate,
      referenceDb: this.referenceDb,
      seatDb: this.seatDb,
      seatVsReference: this.referenceDb && this.seatDb ? shapeDiff(this.seatDb, this.referenceDb) : null,
      vsStandard: latest ? shapeDiff(latest, standard) : null,
      speaking: this.speaking,
    };
  }
}
