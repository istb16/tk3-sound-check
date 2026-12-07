/**
 * ダイナミクスチェックの解析。会場で鳴っている声の短時間ラウドネス（BS.1770、3秒窓）を
 * 100ms ごとに積み、コンプレッサーを掛けるかどうか・どう掛けるかを決めるための分布を出す。
 *
 * 自動で「ratio 4:1」とは言わない。素の音とパラメータを同時に推定するのは不良設定で
 * （Ma et al., JAES 2015 は技術者の設定を回帰で写すのに実験を要した）、この道具は
 * **掛ける人が自分で決めるための分布**を見せる:
 *
 * - **区間ごとの大きさの差** — 「区切る」を押して区間を分ける。話者ごとに区切れば話者間の
 *   差、コンプを入れる前と後で区切れば前後の比較になる。会議・講演でコンプを入れる
 *   いちばんの理由は話者ごとの差である
 * - **区間の中の揺れ（LRA、EBU Tech 3342）** — 1人の話者がどれだけ大小に揺れているか
 * - **閾値の目安** — 分布の上側のどこから掛かるか。中央値から何 LU 上かで言う
 *   （dBFS の数字は卓のメーターと一致しないので、差で言う）
 * - **ピークと声の大きさの差** — 声の大きさ（中央値）より、瞬間の山がどれだけ上に出るか
 *
 * 絶対値（LUFS）は出さない。マイクの感度が分からないので、出せるのは差と幅だけである。
 *
 * DOM非依存。Node からそのまま呼べること。
 */

import {
  BLOCK_SEC, ShortTermLoudness, gateForRange, LOUDNESS_FLOOR,
} from '../../lib/dsp/loudness.ts';
import { dbfs, percentileSorted } from '../../lib/dsp/stats.ts';

/**
 * 区間の数値を出すのに要る**ゲートを通った短時間ラウドネスの秒数**。
 *
 * EBU R 128 は 1 分未満の番組に LRA を使うことを勧めていない。同じ話者の別の内容どうしで
 * LRA がどれだけ揺れるかを `validation/dynamics-live.md` で測り、この長さにした。
 */
export const MIN_SECTION_SEC = 60;

/**
 * 区間どうしの中央値の差を「違う」と言う下限[LU]。
 *
 * 同じ話者・同じ調子の別の内容どうしでも、区間の中央値は揺れる。その揺れの上限を
 * `validation/dynamics-live.md` で測り、それを超える差だけを言う。
 */
export const SECTION_DIFF_LU = 2;

/**
 * 区間どうしの LRA の差を「違う」と言う下限[LU]。
 *
 * 同じ話者・別の内容でも LRA は最大 3.5 LU ずれた（調整用、短い区間）。文の数が少ないと
 * 「たまたま大きく読んだ文」の数で p95 が動く。**コンプの前後の比較には使わない**——
 * 声の山に掛ける普通の設定では LRA は 1〜1.5 LU しか縮まず、この揺れに埋もれる
 * （`validation/dynamics-live.md`）。
 */
export const LRA_DIFF_LU = 4;

/**
 * 区間どうしの「声の山の高さ」の差を「違う」と言う下限[LU]。コンプの前後を比べるのはこれ。
 *
 * 同じ話者・別の内容で −1.5〜+0.9 LU ずれた（12話者・3つの会場）。それより大きく下がった
 * ときだけ「山が抑えられた」と言う。上側 30% に掛かる 3:1 のコンプで −0.8〜−3.3 LU 下がるので、
 * 弱く掛けたときは見落とす——**空振りは見落としより重い**。
 */
export const SWELL_DIFF_LU = 1.5;

/** 区間は何個まで持つか。古いほうから捨てる */
export const MAX_SECTIONS = 8;

/** 閾値の目安として出す、上側の割合（その割合の時間だけ掛かる位置） */
export const THRESHOLD_SHARES = [0.3, 0.1] as const;

/** 1区間の集計 */
export interface SectionStats {
  /** 1 から数える */
  n: number;
  /** ゲートを通った短時間ラウドネスの秒数（≒声が鳴っていた時間） */
  speechSec: number;
  /** 数値を出せるだけたまったか */
  ready: boolean;
  /** 中央値[LUFS]。**画面には区間1との差としてだけ出す** */
  medianLufs: number | null;
  /** ラウドネスレンジ[LU] */
  lra: number | null;
  /**
   * 声の山の高さ[LU]。瞬時ラウドネス(400ms)の p95 − p70（LRA と同じゲート）。
   *
   * 音節・語の単位で、ふだんの声からどれだけ山が飛び出すか。コンプが掛かるのは
   * この時間の長さ（アタック数 ms〜リリース数百 ms）なので、前後の差はここに出る。
   *
   * **下側（p10 や p50）を使わないのは会場のせい。** 400ms の窓は文の間の暗騒音・残響の
   * 尾も拾い、SNR 15dB のホールでは p95 − p50 が素の声より 2 LU（最大 4.6 LU）広く出た。
   * p70 より上は声だけで埋まるので、会場の影響は ±1 LU に収まる。
   */
  swell: number | null;
  /** 上側の割合ごとの、中央値からの位置[LU]。THRESHOLD_SHARES と同じ順 */
  thresholdAbove: number[] | null;
  /** ピーク（ブロックごとのサンプルピークの p99）が中央値より何 dB 上か */
  peakAbove: number | null;
  /** 分布の図に使う、中央値からの差[LU]のヒストグラム（-15〜+10、1 LU 刻み） */
  histogram: number[] | null;
}

/** ヒストグラムの範囲[LU]（中央値からの差） */
export const HIST_LO = -15;
export const HIST_HI = 10;

class Section {
  readonly n: number;
  shortTerm: number[] = [];
  momentary: number[] = [];
  peaks: number[] = [];
  /** 上の3つの各値が何番目のブロックのものか（途中で区切り直すため） */
  shortTermAt: number[] = [];
  momentaryAt: number[] = [];
  peaksAt: number[] = [];
  constructor(n: number) { this.n = n; }

  /** `block` 番目以降を取り出して、この区間からは外す */
  takeFrom(block: number, into: Section): void {
    const cut = (at: number[]) => { let i = at.length; while (i > 0 && at[i - 1] >= block) i--; return i; };
    const a = cut(this.shortTermAt), b = cut(this.momentaryAt), c = cut(this.peaksAt);
    into.shortTerm = this.shortTerm.splice(a); into.shortTermAt = this.shortTermAt.splice(a);
    into.momentary = this.momentary.splice(b); into.momentaryAt = this.momentaryAt.splice(b);
    into.peaks = this.peaks.splice(c); into.peaksAt = this.peaksAt.splice(c);
  }

  stats(): SectionStats {
    const gated = gateForRange(this.shortTerm);
    const speechSec = gated.length * BLOCK_SEC;
    const ready = speechSec >= MIN_SECTION_SEC;
    if (gated.length === 0) {
      return { n: this.n, speechSec, ready, medianLufs: null, lra: null, swell: null, thresholdAbove: null, peakAbove: null, histogram: null };
    }
    const median = percentileSorted(gated, 0.5);
    const lra = percentileSorted(gated, 0.95) - percentileSorted(gated, 0.1);
    const gm = gateForRange(this.momentary);
    const swell = gm.length > 0 ? percentileSorted(gm, 0.95) - percentileSorted(gm, 0.7) : null;
    // 閾値の目安は、コンプが反応する時間の長さ（瞬時）の分布で、ふだんの声（短時間の中央値）
    // から何 LU 上かで言う
    const thresholdAbove = gm.length > 0
      ? THRESHOLD_SHARES.map((s) => percentileSorted(gm, 1 - s) - median)
      : null;
    const peaks = this.peaks.filter((p) => p > 0).sort((a, b) => a - b);
    const peakAbove = peaks.length > 0 ? dbfs(percentileSorted(peaks, 0.99)) - median : null;
    const histogram = new Array<number>(HIST_HI - HIST_LO).fill(0);
    for (const v of gated) {
      const i = Math.floor(v - median) - HIST_LO;
      histogram[Math.max(0, Math.min(histogram.length - 1, i))]++;
    }
    return { n: this.n, speechSec, ready, medianLufs: median, lra, swell, thresholdAbove, peakAbove, histogram };
  }
}

export interface DynamicsState {
  /** 直近の短時間ラウドネス[LUFS]。バーを動かすためだけに使う（数字では出さない） */
  shortTerm: number | null;
  /** いまの区間を含む全区間。古い順 */
  sections: SectionStats[];
  /** 更新したブロック数 */
  blocks: number;
}

export class DynamicsMeter {
  readonly sampleRate: number;
  private st: ShortTermLoudness;
  private sections: Section[] = [new Section(1)];
  private seq = 1;
  private last: number | null = null;
  private blocks = 0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.st = new ShortTermLoudness(sampleRate);
  }

  /**
   * 中断から戻ったとき。**区間は持ち越し、3秒窓だけ空にする**——空にしないと、止まる前の
   * 音と戻った後の音が1つの窓で平均される。
   */
  resume(): void {
    this.st = new ShortTermLoudness(this.sampleRate);
    this.last = null;
  }

  push(chunk: Float32Array): boolean {
    return this.st.push(chunk, ({ shortTerm, momentary, peak }) => {
      const b = this.blocks++;
      this.last = shortTerm;
      const cur = this.sections[this.sections.length - 1];
      if (shortTerm !== null && shortTerm > LOUDNESS_FLOOR) { cur.shortTerm.push(shortTerm); cur.shortTermAt.push(b); }
      if (momentary !== null && momentary > LOUDNESS_FLOOR) { cur.momentary.push(momentary); cur.momentaryAt.push(b); }
      cur.peaks.push(peak);
      cur.peaksAt.push(b);
    });
  }

  /**
   * いまの区間を閉じて、次の区間を始める。いまの区間に声がまだほとんど無ければ
   * （区切りを押し直しただけ）新しい区間を足さず、いまの区間を空にする。
   */
  split(): void {
    const cur = this.sections[this.sections.length - 1];
    if (cur.shortTerm.length === 0) {
      this.sections[this.sections.length - 1] = new Section(cur.n);
      return;
    }
    this.sections.push(new Section(++this.seq));
    if (this.sections.length > MAX_SECTIONS) this.sections.shift();
  }

  /**
   * 過去のブロックの位置で区切る（話者が替わったようだと分かったのは十数秒後なので、
   * 替わったところまで戻って区切る、#28 の候補4）。`block` 番目以降が次の区間に入る。
   * いまの区間の頭より前なら、ふつうの区切りと同じ
   */
  splitAt(block: number): void {
    const cur = this.sections[this.sections.length - 1];
    if (cur.shortTerm.length === 0) { this.split(); return; }
    const next = new Section(this.seq + 1);
    cur.takeFrom(block, next);
    if (cur.shortTerm.length === 0) {
      // 戻った先が区間の頭より前: 区間の全部が次の話者。番号は変えずにそのまま続ける
      next.takeFrom(-Infinity, cur);
      return;
    }
    this.seq++;
    this.sections.push(next);
    if (this.sections.length > MAX_SECTIONS) this.sections.shift();
  }

  /** 区間をすべて捨てて、区間1から始め直す */
  reset(): void {
    this.sections = [new Section(1)];
    this.seq = 1;
  }

  /** 更新したブロック数。`state` と違って集計をしないので、毎チャンク読んでよい */
  get blockCount(): number {
    return this.blocks;
  }

  /** 閉じた区間の集計はもう変わらないので一度だけ計算する */
  private readonly closed = new WeakMap<Section, SectionStats>();

  get state(): DynamicsState {
    const last = this.sections.length - 1;
    return {
      shortTerm: this.last,
      sections: this.sections.map((s, i) => {
        if (i === last) return s.stats();
        let c = this.closed.get(s);
        if (!c) { c = s.stats(); this.closed.set(s, c); }
        return c;
      }),
      blocks: this.blocks,
    };
  }
}
