/**
 * 帯域ごとの「声と暗騒音の比」。ルームチェックの窓と同じ長さの 20ms フレームを、
 * オクターブ帯域ごとに流しながら積む。
 *
 * 有音（声）と無音の分け方は全帯域の SNR と同じ規則（`noiseFrameMask`）だが、
 * **帯域ごとに、その帯域自身のレベルで分ける。** 全帯域のレベルで分けると、低い唸りが
 * 大きい会場では、全体としては小さいが 4k 帯では主役の音（サ行などの摩擦音）が「無音」に
 * 入り、4k 帯の暗騒音を声で見積もってしまう（実測: 真値 77dB の 4k 帯を 15dB 未満と言った）。
 *
 * **マイクの周波数特性は打ち消し合う。** 同じ帯域の声と暗騒音を同じマイクで拾った比なので、
 * スマホのマイクが低音を拾いにくくても、比には効かない（両方が同じだけ弱くなる）。
 * 絶対値の NC/RC 曲線は出せないが、「空調が 250 帯で声に近い」は言える
 * （SII の帯域可聴度と同じ考え方。ANSI S3.5）。
 *
 * DOM非依存。
 */

import { BiquadCascade, bandpassRbj } from '../../lib/dsp/biquad.ts';
import { bandsBelowNyquist } from '../../lib/dsp/octave.ts';
import { clamp } from '../../lib/dsp/stats.ts';
import { dropLeadingZeros, noiseFrameMask, snrFrameSize } from '../../lib/speech/estimators.ts';

/** 出す帯域[Hz]。話し声の明瞭さを担う範囲。8k はスマホのマイクと検証素材で測れない */
export const BAND_SNR_CENTERS_HZ = [125, 250, 500, 1000, 2000, 4000] as const;

/**
 * 「この帯域で暗騒音が声に近い」と言う境界[dB]。全帯域の SNR の「使える」の境界
 * （ANSI/ASA S12.60 の +15dB）と同じ値。SII の帯域可聴度は SNR +15dB で満点になる
 * （ANSI S3.5）——それを下回ると、その帯域の声の一部が暗騒音に覆われ始める。
 */
export const BAND_SNR_CALL_DB = 15;

/**
 * 表示の上限[dB]。これより大きい値は「この帯域では暗騒音はほとんど聞こえない」で十分で、
 * 推定も当てにならない（暗騒音より残響の尾や声の残りを拾う。実測で真値 60dB の帯域が
 * 30dB 前後と出た）。
 */
export const BAND_SNR_MAX_DB = 30;
/** 表示の下限[dB]。声のパワーが暗騒音以下に出たとき（引き算が負）の値 */
export const BAND_SNR_MIN_DB = -10;

/** サンプルレートで測れる帯域 */
export function bandSnrBandsFor(sampleRate: number): number[] {
  return bandsBelowNyquist(BAND_SNR_CENTERS_HZ, sampleRate);
}

export class BandSnrMeter {
  readonly bands: number[];
  private readonly sampleRate: number;
  private readonly frameSize: number;
  private readonly filters: BiquadCascade[];
  /** フレームの数（窓の長さ） */
  private readonly capacity: number;
  /** [帯域][フレーム] の平均パワー（リング） */
  private readonly bandPow: Float64Array[];
  private head = 0;
  private filled = 0;
  private inFrame = 0;
  /** 0 でないサンプルが届いたか */
  private started = false;
  private readonly acc: Float64Array;

  constructor(sampleRate: number, windowSec: number) {
    this.sampleRate = sampleRate;
    this.bands = bandSnrBandsFor(sampleRate);
    this.frameSize = snrFrameSize(sampleRate);
    this.capacity = Math.max(1, Math.round((windowSec * sampleRate) / this.frameSize));
    this.filters = this.bands.map((c) => {
      const bp = bandpassRbj(c, Math.SQRT2, sampleRate);
      return new BiquadCascade([bp, bp]);
    });
    this.bandPow = this.bands.map(() => new Float64Array(this.capacity));
    this.acc = new Float64Array(this.bands.length);
  }

  push(input: Float32Array): void {
    // マイクの音が届く前の 0 は暗騒音ではないので、積み始めない（理由は dropLeadingZeros の注記）
    if (!this.started && !input.some((v) => v !== 0)) return;
    const chunk = this.started ? input : dropLeadingZeros(input);
    this.started = true;
    const filtered = this.filters.map((f) => f.process(chunk));
    for (let i = 0; i < chunk.length; i++) {
      for (let b = 0; b < filtered.length; b++) this.acc[b] += filtered[b][i] * filtered[b][i];
      if (++this.inFrame < this.frameSize) continue;
      for (let b = 0; b < filtered.length; b++) {
        this.bandPow[b][this.head] = this.acc[b] / this.frameSize;
        this.acc[b] = 0;
      }
      this.inFrame = 0;
      this.head = (this.head + 1) % this.capacity;
      if (this.filled < this.capacity) this.filled++;
    }
  }

  /** リングの中身を古い順に */
  private ordered(a: Float64Array): number[] {
    const out: number[] = [];
    const start = this.filled < this.capacity ? 0 : this.head;
    for (let k = 0; k < this.filled; k++) out.push(a[(start + k) % this.capacity]);
    return out;
  }

  /**
   * 帯域ごとの SNR[dB]。無音のフレームが取れない（声が途切れない・暗騒音と声が分けられない）
   * 帯域は null。
   */
  compute(rt60Sec: number | null): (number | null)[] {
    if (this.filled < 4) return this.bands.map(() => null);
    return this.bandPow.map((ring) => {
      const p = this.ordered(ring);
      const { active, usableForNoise } = noiseFrameMask(p.map(Math.sqrt), this.sampleRate, rt60Sec);
      let sA = 0, sN = 0, nA = 0, nN = 0;
      for (let i = 0; i < p.length; i++) {
        if (active[i]) { sA += p[i]; nA++; }
        else if (usableForNoise[i]) { sN += p[i]; nN++; }
      }
      if (nA === 0 || nN === 0) return null;
      const noise = sN / nN;
      if (noise <= 0) return null;
      // 有音のフレームは「声 + 暗騒音」。暗騒音のぶんを引く
      const speech = sA / nA - noise;
      if (speech <= 0) return BAND_SNR_MIN_DB;
      const db = 10 * Math.log10(speech / noise);
      return clamp(db, BAND_SNR_MIN_DB, BAND_SNR_MAX_DB);
    });
  }
}
