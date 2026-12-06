/**
 * 明瞭度（STI、IEC 60268-16）の計算。残響時間と帯域ごとの SNR から**統計的な部屋のモデル**で
 * 変調伝達関数を求める方法と、インパルス応答から求める間接法の両方を持つ（#28）。
 *
 * **いまは画面には出していない。** ルームチェックの測定値から計算すると、真値より 0.01〜0.16 低く出て
 * （直接音を数えないため）IEC の区分がほとんど一致せず、暗騒音のある会場では残響時間や帯域の SNR が
 * 揃わずに出せないことが多かった（`validation/room-live.md`、docs/design/room.md）。検証が使うので
 * 測り方として lib に置いてある。
 *
 *   m_k(F) = [1 + (2πF·T/13.8)²]^(−1/2) · [1 + 10^(−SNR_k/10)]^(−1)
 *
 * 前半は指数的に減衰する残響（拡散音場）が変調を均す分、後半は暗騒音が変調を薄める分
 * （Houtgast & Steeneken）。音を出さずに、すでに測っている2つの量だけで計算できる。
 *
 * **直接音を数えない**（拡散音場の仮定）。直接音があれば変調はもっと残るので、
 * 実際の STI はこれより高い——この値は「少なくともこのくらい」の目安になる。直接音の割合
 * （DRR）を声から推定する方法はまだ当てにならない（ACE challenge）ので、推定しない。
 *
 * **聴覚のマスキングと聴こえの閾値の補正はしない。** どちらも絶対音圧が要り、この道具は
 * それを知らない。大きな音でマスキングが効く会場では、実際の STI はこれより少し低い。
 *
 * DOM非依存。
 */

/** STI のオクターブ帯域[Hz] */
export const STI_BANDS_HZ = [125, 250, 500, 1000, 2000, 4000, 8000] as const;

/** 変調周波数[Hz]（0.63〜12.5Hz、1/3オクターブ間隔の14個） */
export const MOD_FREQS_HZ = [
  0.63, 0.8, 1, 1.25, 1.6, 2, 2.5, 3.15, 4, 5, 6.3, 8, 10, 12.5,
] as const;

/**
 * 帯域の重み（IEC 60268-16:2011 以降、男声）。α は帯域ごと、β は隣り合う帯域の冗長の補正。
 * Σα − Σβ = 1。
 */
const ALPHA = [0.085, 0.127, 0.230, 0.233, 0.309, 0.224, 0.173];
const BETA = [0.085, 0.078, 0.065, 0.011, 0.047, 0.095];

/** IEC 60268-16 の区分の下端（悪い・不十分・まあまあ・良い・優秀） */
export type StiRating = 'bad' | 'poor' | 'fair' | 'good' | 'excellent';
export function rateSti(sti: number): StiRating {
  if (sti < 0.3) return 'bad';
  if (sti < 0.45) return 'poor';
  if (sti < 0.6) return 'fair';
  if (sti < 0.75) return 'good';
  return 'excellent';
}

/** 変調度 → 伝達指数（TI）。実効 SNR に直して ±15dB で切り、0..1 に写す */
function transmissionIndex(m: number): number {
  const mm = Math.min(Math.max(m, 1e-9), 1 - 1e-9);
  const snrEff = 10 * Math.log10(mm / (1 - mm));
  return (Math.min(15, Math.max(-15, snrEff)) + 15) / 30;
}

/**
 * 帯域ごと・変調周波数ごとの変調度 m[k][f] から STI を求める（IEC 60268-16 の集計）。
 * `m` は STI_BANDS_HZ と MOD_FREQS_HZ の順。
 */
export function stiFromMtf(m: readonly (readonly number[])[]): number {
  const mti = m.map((row) => row.reduce((s, v) => s + transmissionIndex(v), 0) / row.length);
  let sti = 0;
  for (let k = 0; k < mti.length; k++) sti += ALPHA[k] * mti[k];
  for (let k = 0; k < mti.length - 1; k++) sti -= BETA[k] * Math.sqrt(mti[k] * mti[k + 1]);
  return Math.min(1, Math.max(0, sti));
}

/** 統計的な部屋のモデルの変調度。T は残響時間[秒]、snrDb はその帯域の SNR */
export function statisticalMtf(rt60Sec: number, snrDb: number, modHz: number): number {
  const reverb = 1 / Math.sqrt(1 + Math.pow((2 * Math.PI * modHz * rt60Sec) / 13.8, 2));
  const noise = 1 / (1 + Math.pow(10, -snrDb / 10));
  return reverb * noise;
}

/**
 * 残響時間と帯域ごとの SNR から STI の目安を出す。
 *
 * `bands` / `snrDb` はルームチェックの帯域ごとの SNR（125〜4k）。**8k 帯は 4k 帯の SNR を
 * 使う**——スマホのマイクと 16kHz の素材では 8k 帯の SNR を測れないため。8k 帯の重みは
 * 0.173 で、話し声のこの帯域は小さく暗騒音も小さいことが多い。
 * SNR が分けられない帯域（null）が1つでもあれば null を返す（推測で埋めない）。
 */
export function estimateSti(
  rt60Sec: number, bands: readonly number[], snrDb: readonly (number | null)[],
): number | null {
  const snrAt = (hz: number): number | null => {
    const i = bands.indexOf(hz);
    if (i >= 0) return snrDb[i] ?? null;
    if (hz === 8000) return snrAt(4000);
    return null;
  };
  const m: number[][] = [];
  for (const hz of STI_BANDS_HZ) {
    const s = snrAt(hz);
    if (s === null) return null;
    m.push(MOD_FREQS_HZ.map((f) => statisticalMtf(rt60Sec, s, f)));
  }
  return stiFromMtf(m);
}

/**
 * インパルス応答（帯域で絞ったもの）の2乗から変調度を求める（IEC 60268-16 の間接法、
 * Schroeder）。検証で真値を作るのに使う。`snrDb` はその帯域の SNR。
 */
export function impulseResponseMtf(h: Float32Array, sampleRate: number, snrDb: number, modHz: number): number {
  let re = 0, im = 0, e = 0;
  for (let i = 0; i < h.length; i++) {
    const p = h[i] * h[i];
    const w = (2 * Math.PI * modHz * i) / sampleRate;
    re += p * Math.cos(w);
    im -= p * Math.sin(w);
    e += p;
  }
  if (e <= 0) return 0;
  return (Math.hypot(re, im) / e) / (1 + Math.pow(10, -snrDb / 10));
}
