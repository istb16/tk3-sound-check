/**
 * ルームチェックの解析。会場で鳴っている音（PAの声）を客席で聞き続け、
 * 部屋の残響時間と、声と暗騒音の比（SNR）を出す。
 *
 * **推定器は音質チェックと同じもの**（`lib/speech/estimators.ts`）。録音1本を
 * 丸ごと解析する推定器なので、直近 `ROOM_WINDOW_SEC` 秒を貯め続け、
 * `ANALYZE_INTERVAL_SEC` 秒ごとにその窓を解析し直す。リアルタイムに作り直さず
 * 既存の推定器を使うのは、そちらには実測の誤差表（validation/report.md）があるからで、
 * 作り直せばそれを全部測り直すことになる。
 *
 * 会場で測るときに音質チェックの録音と違う点は2つあり、どちらも
 * `validation/room-live.md` で測った:
 *
 *  - 部屋が大きい。音質チェックの検証は RT60 0.2〜1.0秒の会議室だったが、
 *    ホールは 1〜2秒ある
 *  - 客席は残響音の場にいる。直接音より残響音のほうが大きい席が普通
 *
 * DOM非依存。Node からそのまま呼べること。
 */

import { estimateReverb, estimateSnr } from '../../lib/speech/estimators.ts';
import { BandSnrMeter } from './band-snr.ts';

/**
 * 解析する窓の長さ[秒]（実時間）。
 *
 * 残響の推定は、声が途切れたあとの減衰（イベント）を数件集めて中央値を取る。
 * 確定値と呼ぶには4件と、20dB 落ちきったものが1件要る。話し声なら数秒に1回は
 * 途切れるが、ホールでは残響が長く、次の声が始まる前に 20dB 落ちきる途切れは少ない。
 *
 * 調整用の6話者で 20/30/45/60秒を比べた（`node validation/room-live.ts --sweep`）。
 * 確定値の平均誤差はどの窓でも 0.1秒前後で変わらず、変わるのは**確定値が出る割合**
 * だった。RT60 1.4秒で 21〜31%（20秒）→ 67〜82%（60秒）、2.0秒で 1〜2% → 24〜28%。
 * 部屋の残響はその場で変わるものではないので、反応の速さより確定値が出ることを取った。
 * 窓が埋まるまでの間も解析はするが、画面はそれを参考値として出す。
 */
export const ROOM_WINDOW_SEC = 60;

/** 窓を解析し直す間隔[秒]。推定は1回あたり数十ms かかるので毎チャンクはやらない */
export const ANALYZE_INTERVAL_SEC = 2;

/**
 * 判定の境界になる SNR[dB]。音質チェックのノイズ軸の境界と同じ値
 * （満点 45dB に対する達成率 0.55 / 0.35）。
 *
 *   25dB … 会議音声の指針が「良好」とする 20dB より厳しい側
 *   15dB … ANSI/ASA S12.60 が学習空間に求める信号対雑音比 +15dB
 */
export const SNR_GOOD_DB = 25;
export const SNR_USABLE_DB = 15;

/**
 * 部屋の広さの区分と代表容積[m³]。容積はこの道具からは測れないので選んでもらう。
 *
 * 目安の残響時間は DIN 18041 の「授業・会話」（A3）の式 0.32·lg V − 0.17 秒（在室時）。
 * 講演も話し声を届ける用途なので同じ式を使う。DIN 18041 が扱うのは容積 5000m³ 程度まで
 * なので、それより大きいホールでは目安を外挿していることになる。
 */
export type RoomSize = 'small' | 'medium' | 'large';
export const ROOM_VOLUME_M3: Record<RoomSize, number> = {
  small: 250,
  medium: 1000,
  large: 4000,
};

/** DIN 18041 A3 の目安残響時間[秒]（在室時） */
export function targetRt60Sec(volumeM3: number): number {
  return 0.32 * Math.log10(volumeM3) - 0.17;
}

/**
 * 目安に対する比の境界。**この道具が決めた値であって規格の値ではない。**
 *
 * 測るのは多くの場合、空席の多い会場である。人は音を吸うので、空席の会場は満席より
 * 響きが長い。目安ちょうどを「良い」の境界にすると、空席で測った正常な会場を
 * 「響きが長い」と言いすぎる。そこで目安の 1.2倍までは目安どおりとした。
 */
export const RT60_OK_RATIO = 1.2;
export const RT60_LONG_RATIO = 1.6;

export type ReverbRating = 'ok' | 'long' | 'too-long';
export type SnrRating = 'good' | 'usable' | 'poor';

export function rateReverb(rt60Sec: number, size: RoomSize): ReverbRating {
  const ratio = rt60Sec / targetRt60Sec(ROOM_VOLUME_M3[size]);
  if (ratio <= RT60_OK_RATIO) return 'ok';
  if (ratio <= RT60_LONG_RATIO) return 'long';
  return 'too-long';
}

export function rateSnr(snrDb: number): SnrRating {
  if (snrDb >= SNR_GOOD_DB) return 'good';
  if (snrDb >= SNR_USABLE_DB) return 'usable';
  return 'poor';
}

export interface RoomState {
  /** 聞き始めてからの実時間[秒] */
  listenedSec: number;
  /** 窓が埋まるまでの残り[秒]。0 なら窓は埋まっている */
  windowRemainingSec: number;
  /** 推定した残響時間[秒]。測れなければ null */
  rt60Sec: number | null;
  /** 確定値か（減衰が4件以上、20dB 落ちきったものが1件以上） */
  rt60Confident: boolean;
  /** 窓の中で使えた減衰の件数 */
  rt60Events: number;
  /** 声と暗騒音の比[dB]。分けられなければ null */
  snrDb: number | null;
  /** 帯域ごとの SNR を出す帯域の中心[Hz] */
  bands: number[];
  /** 帯域ごとの声と暗騒音の比[dB]。`bands` と同じ順。分けられない帯域は null */
  bandSnrDb: (number | null)[];
  /** 解析した回数。画面が更新を知るため */
  analyses: number;
}

export const EMPTY_ROOM_STATE: RoomState = {
  listenedSec: 0,
  windowRemainingSec: ROOM_WINDOW_SEC,
  rt60Sec: null,
  rt60Confident: false,
  rt60Events: 0,
  snrDb: null,
  bands: [],
  bandSnrDb: [],
  analyses: 0,
};

export class RoomMeter {
  private readonly sampleRate: number;
  private readonly windowSamples: number;
  private readonly intervalSamples: number;
  /** 直近の窓のリングバッファ */
  private readonly ring: Float32Array;
  private writePos = 0;
  private filled = 0;
  private total = 0;
  private sinceAnalysis = 0;
  private current: RoomState = EMPTY_ROOM_STATE;
  private readonly bandSnr: BandSnrMeter;

  constructor(
    sampleRate: number,
    { windowSec = ROOM_WINDOW_SEC, intervalSec = ANALYZE_INTERVAL_SEC } = {},
  ) {
    this.sampleRate = sampleRate;
    this.windowSamples = Math.round(windowSec * sampleRate);
    this.intervalSamples = Math.round(intervalSec * sampleRate);
    this.ring = new Float32Array(this.windowSamples);
    this.bandSnr = new BandSnrMeter(sampleRate, windowSec);
    this.current = { ...EMPTY_ROOM_STATE, bands: this.bandSnr.bands, bandSnrDb: this.bandSnr.bands.map(() => null) };
  }

  /** チャンクを足す。解析し直したら true */
  push(chunk: Float32Array): boolean {
    this.bandSnr.push(chunk);
    for (let i = 0; i < chunk.length; i++) {
      this.ring[this.writePos] = chunk[i];
      this.writePos = (this.writePos + 1) % this.windowSamples;
    }
    this.filled = Math.min(this.windowSamples, this.filled + chunk.length);
    this.total += chunk.length;
    this.sinceAnalysis += chunk.length;
    if (this.sinceAnalysis < this.intervalSamples) return false;
    this.sinceAnalysis = 0;
    this.analyze();
    return true;
  }

  get state(): RoomState {
    return this.current;
  }

  /** 窓の中身を古い順に並べる */
  private windowData(): Float32Array {
    if (this.filled < this.windowSamples) return this.ring.slice(0, this.filled);
    const out = new Float32Array(this.windowSamples);
    out.set(this.ring.subarray(this.writePos));
    out.set(this.ring.subarray(0, this.writePos), this.windowSamples - this.writePos);
    return out;
  }

  private analyze(): void {
    const data = this.windowData();
    const reverb = estimateReverb(data, this.sampleRate);
    // 残響の尾をノイズに数えないよう、音質チェックと同じく RT60 を渡す
    const snr = estimateSnr(data, this.sampleRate, reverb.rt60Sec);
    this.current = {
      listenedSec: this.total / this.sampleRate,
      windowRemainingSec: Math.max(0, (this.windowSamples - this.filled) / this.sampleRate),
      rt60Sec: reverb.rt60Sec,
      rt60Confident: reverb.confident,
      rt60Events: reverb.events,
      snrDb: snr.snrDb,
      bands: this.bandSnr.bands,
      bandSnrDb: this.bandSnr.compute(reverb.rt60Sec),
      analyses: this.current.analyses + 1,
    };
  }
}
