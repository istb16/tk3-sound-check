/**
 * 場所の測定の取り込み（#16 客席の音量差）。押してから届いたフレームを積み、
 * **その場所で測った音**だけで有音を判定し直して、声10秒ぶんがたまったら渡す。
 *
 * 差・誤差幅・混合・違う音の判定は `VolumeMeter` が行う（比較の窓と同じ規則で見るため）。
 * ここが持つのは「どのフレームを、その場所の声として使うか」だけである。
 *
 * DOM非依存。`level.ts` の定数は引数で受け取る（循環した import を作らないため）。
 */

import { percentile } from '../../lib/dsp/stats.ts';

/**
 * 場所の測定で、基準より何 dB 下まで有音とみなしてよいか（ゲートの床を基準から下げる量）。
 *
 * 比較の窓のゲートは床を基準に固定している（`gateThresholdDb`）。そのままだと、基準から
 * 9dB 小さい席では声の弱いほうの音節が床の下に落ち、強い音節だけが平均されて**差が
 * 小さく出る**（実測 VCTK: 真値 -9dB の席が -1dB 前後と出た）。遠い席が 6〜10dB
 * 小さいのは普通なので、場所の測定では床をこのぶん下げ、**その場所で測った音の p95**
 * から有音の幅（`ACTIVE_RANGE_DB`）下を有音とする。
 *
 * 床そのものは残す——間が続いたときに暗騒音を有音と数えないため（`gateThresholdDb` の
 * 注記と同じ理由）。基準の 24dB 下（= 12 + 12）まで追える。
 */
export const PLACE_EXTRA_RANGE_DB = 12;

/** ゲートを引く前に要る実時間のフレーム数（2秒）。p95 を当てにできる最小 */
const PLACE_MIN_FRAMES = 20;

export interface PlaceCaptureOptions {
  /** 基準のレベル[dBFS]。ゲートの床をここから決める */
  referenceDb: number;
  /** 集める有音フレームの数（声10秒） */
  windowFrames: number;
  /** これより古いフレームは捨てる（実時間の上限） */
  maxSpanFrames: number;
  /** 有音とみなす幅[dB]（p95 からこれだけ下まで） */
  rangeDb: number;
  /** 完全な無音の下限[dB]。これ以下は有音に数えない */
  floorDb: number;
}

/** 揃った声10秒ぶん。フレームごとのパワーと、帯域パワーの平均 */
export interface PlaceFrames {
  powers: number[];
  meanBands: number[];
}

export class PlaceCapture {
  private readonly opts: PlaceCaptureOptions;
  /** 押してから届いた**全フレーム**。有音かどうかはこの中の p95 で決め直す */
  private frames: { levelDb: number; power: number; bands: number[]; at: number }[] = [];
  /** いま有音とみなしているフレームの数（残り秒数の表示用） */
  private activeCount = 0;

  constructor(opts: PlaceCaptureOptions) {
    this.opts = opts;
  }

  /** 揃うまでに足りない有音フレームの数 */
  get remainingFrames(): number {
    return Math.max(0, this.opts.windowFrames - this.activeCount);
  }

  /**
   * 1フレーム積む。帯域は有音かどうかが後から決まるので、全フレームぶん受け取る。
   * 声10秒ぶんの有音が揃ったら、その最新の声10秒を返す。揃うまでは null。
   */
  push(levelDb: number, power: number, bands: number[], at: number): PlaceFrames | null {
    const o = this.opts;
    this.frames.push({ levelDb, power, bands, at });
    const oldest = at - o.maxSpanFrames;
    while (this.frames.length > 0 && this.frames[0].at < oldest) this.frames.shift();
    if (this.frames.length < PLACE_MIN_FRAMES) { this.activeCount = 0; return null; }

    const levels = this.frames.map((f) => f.levelDb).filter((v) => v > o.floorDb);
    if (levels.length === 0) { this.activeCount = 0; return null; }
    const p95 = percentile(levels, 0.95);
    const threshold = Math.max(p95, o.referenceDb - PLACE_EXTRA_RANGE_DB) - o.rangeDb;
    const active = this.frames.filter((f) => f.levelDb > o.floorDb && f.levelDb >= threshold);
    this.activeCount = active.length;
    if (active.length < o.windowFrames) return null;

    const used = active.slice(-o.windowFrames);
    const nBands = used[0].bands.length;
    const meanBands = new Array<number>(nBands).fill(0);
    for (const f of used) for (let i = 0; i < nBands; i++) meanBands[i] += f.bands[i];
    for (let i = 0; i < nBands; i++) meanBands[i] /= used.length;
    return { powers: used.map((f) => f.power), meanBands };
  }
}
