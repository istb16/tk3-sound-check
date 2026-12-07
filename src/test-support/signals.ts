/**
 * 検証用の合成信号。**テスト専用**（製品コードからは import しない）。
 *
 * 推定器の検証に人手のラベル付けが要らないのは、ここで注入した物理量が
 * そのまま真値になるからである。したがってここに置くのは
 * 「測りたいものが入っている信号」と「入っていないが紛らわしい信号」の両方で、
 * 後者のほうが重要になる——空振りを重く見る以上、測るべきは再現率より適合率だから。
 *
 * 置き場所が `src/lib/` ではなく `src/test-support/` なのは、製品に載る層と
 * 載らない層を物理的に分けておくためである。
 */

/** 既定のサンプルレート。製品のマイク録音に合わせる */
export const DEFAULT_SAMPLE_RATE = 48000;

/** 素の正弦波。包絡もノイズも無い */
export function sine(
  freqHz: number, seconds: number, amplitude: number,
  sampleRate = DEFAULT_SAMPLE_RATE,
): Float32Array {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

/** 線形合同法。テストの再現性のため乱数を固定する */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function gaussian(rand: () => number): number {
  // Box-Muller。片方だけ使う
  const u = Math.max(1e-12, rand());
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/**
 * ピンクノイズ。Voss-McCartney ではなく一次のIIR近似で足りる——
 * ここで欲しいのは「低域が持ち上がった広帯域のノイズ」であって、
 * 正確な -3dB/oct ではない。
 */
export function pinkNoise(n: number, rms: number, seed: number): Float32Array {
  const rand = rng(seed);
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = gaussian(rand);
    b0 = 0.99765 * b0 + w * 0.0990460;
    b1 = 0.96300 * b1 + w * 0.2965164;
    b2 = 0.57000 * b2 + w * 1.0526913;
    out[i] = b0 + b1 + b2 + w * 0.1848;
  }
  return scaleToRms(out, rms);
}

/** 白色ノイズ */
export function whiteNoise(n: number, rms: number, seed: number): Float32Array {
  const rand = rng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = gaussian(rand);
  return scaleToRms(out, rms);
}

function scaleToRms(data: Float32Array, target: number): Float32Array {
  let sum = 0;
  for (const v of data) sum += v * v;
  const cur = Math.sqrt(sum / data.length);
  if (cur === 0) return data;
  const g = target / cur;
  for (let i = 0; i < data.length; i++) data[i] *= g;
  return data;
}

export interface ToneOptions {
  /** 鳴き始め[秒] */
  startSec?: number;
  /** 鳴っている長さ[秒]。省略すると最後まで */
  durationSec?: number;
  /** 立ち上がり・立ち下がりの時間[秒]。ハウリングは瞬間には立たない */
  rampSec?: number;
}

/** 正弦波を既存の波形に足す */
export function addTone(
  data: Float32Array,
  sampleRate: number,
  freqHz: number,
  amplitude: number,
  opts: ToneOptions = {},
): Float32Array {
  const start = Math.round((opts.startSec ?? 0) * sampleRate);
  const len = opts.durationSec === undefined
    ? data.length - start
    : Math.round(opts.durationSec * sampleRate);
  const ramp = Math.max(1, Math.round((opts.rampSec ?? 0.02) * sampleRate));
  const end = Math.min(data.length, start + len);

  for (let i = start; i < end; i++) {
    const t = i - start;
    const fadeIn  = Math.min(1, t / ramp);
    const fadeOut = Math.min(1, (end - i) / ramp);
    const env = Math.min(fadeIn, fadeOut);
    data[i] += amplitude * env * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return data;
}

/**
 * 倍音列を足す。歌声・楽器・電源ハムの代わり。
 *
 * ハウリングとの違いはここにしか無い——どちらも細いピークとして持続する。
 * 倍音を伴うかどうかだけが分かれ目である。
 */
export function addHarmonicStack(
  data: Float32Array,
  sampleRate: number,
  fundamentalHz: number,
  amplitude: number,
  partials: number,
  opts: ToneOptions & { vibratoHz?: number; vibratoCents?: number } = {},
): Float32Array {
  const start = Math.round((opts.startSec ?? 0) * sampleRate);
  const len = opts.durationSec === undefined
    ? data.length - start
    : Math.round(opts.durationSec * sampleRate);
  const ramp = Math.max(1, Math.round((opts.rampSec ?? 0.03) * sampleRate));
  const end = Math.min(data.length, start + len);
  const vibHz = opts.vibratoHz ?? 0;
  const vibCents = opts.vibratoCents ?? 0;

  for (let n = 1; n <= partials; n++) {
    const f = fundamentalHz * n;
    if (f >= sampleRate / 2) break;
    const a = amplitude / n; // 1/n の倍音列。声にも楽器にも近い
    let phase = 0;
    for (let i = start; i < end; i++) {
      const t = (i - start) / sampleRate;
      const cents = vibCents * Math.sin(2 * Math.PI * vibHz * t);
      const inst = f * Math.pow(2, cents / 1200);
      phase += (2 * Math.PI * inst) / sampleRate;
      const fadeIn  = Math.min(1, (i - start) / ramp);
      const fadeOut = Math.min(1, (end - i) / ramp);
      data[i] += a * Math.min(fadeIn, fadeOut) * Math.sin(phase);
    }
  }
  return data;
}

/** 拍手・机を叩く音。突出はするが持続しない */
export function addImpulses(
  data: Float32Array,
  sampleRate: number,
  timesSec: number[],
  amplitude: number,
  seed: number,
): Float32Array {
  const rand = rng(seed);
  const decay = Math.round(0.012 * sampleRate); // 12ms で減衰
  for (const t of timesSec) {
    const start = Math.round(t * sampleRate);
    for (let i = 0; i < decay; i++) {
      const k = start + i;
      if (k >= data.length) break;
      data[k] += amplitude * Math.exp(-i / (decay / 4)) * (rand() * 2 - 1);
    }
  }
  return data;
}

/** 端末のマイクの飽和。大きなハウリングで実際に起きる */
export function clipHard(data: Float32Array, ceiling = 1): Float32Array {
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.max(-ceiling, Math.min(ceiling, data[i]));
  }
  return data;
}

/** 秒数ぶんの無音バッファ */
export function silence(seconds: number, sampleRate = DEFAULT_SAMPLE_RATE): Float32Array {
  return new Float32Array(Math.round(sampleRate * seconds));
}

/**
 * 文ごとに大きさが揺れる「話し声の代用」。
 *
 * ピンクノイズの塊（1.5〜3.5秒＝1文）を、間（0.3〜1.2秒）を挟んで並べ、塊ごとに
 * 標準偏差 `sdDb` の正規乱数で大きさを変える。塊の中は音節ごとに強弱を付ける。**実際の話し声は、同じ人が同じ調子で
 * 読み上げても文ごとの有効音声レベルが 1.2〜2.0dB 揺れる**（VCTK の実測）ので、
 * 既定値は 1.7dB。ボリュームチェックが「フェーダーに触れていないのに変わったと
 * 出す」不具合は、定常音のテストでは再現しなかった。
 *
 * `gain` は全体に掛ける倍率（フェーダー操作の代わり）。間には声の 40dB 下の
 * 暗騒音を敷く（デジタルの無音だとゲートの振る舞いが現実と変わる）。
 */
export function swayingTalk(
  seconds: number,
  sampleRate: number,
  seed: number,
  { sdDb = 1.7, gain = 1, rms = 0.05 }: { sdDb?: number; gain?: number; rms?: number } = {},
): Float32Array {
  const rand = rng(seed);
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const bed = pinkNoise(n, rms * 0.01, seed + 1);
  let i = 0;
  let part = 0;
  while (i < n) {
    const len = Math.min(n - i, Math.round((1.5 + rand() * 2) * sampleRate));
    const g = rms * gain * Math.pow(10, (gaussian(rand) * sdDb) / 20);
    const burst = pinkNoise(len, 1, seed + 100 + part++);
    // 文の中も一定ではない。音節（0.15〜0.3秒）ごとに強弱があり、標準偏差 5dB で揺れる。
    // これが無いと、文の境目だけに段差がある「話し声に無い形」になる——実音声では
    // 文の中の揺れのほうがずっと大きく、段差の判定はそれを基準に揺れを見積もっている
    let j = 0;
    while (j < len) {
      const syl = Math.min(len - j, Math.round((0.15 + rand() * 0.15) * sampleRate));
      const sg = g * Math.pow(10, (gaussian(rand) * 5) / 20);
      for (let k = 0; k < syl; k++) {
        const env = Math.sin((Math.PI * (k + 0.5)) / syl);
        out[i + j + k] = burst[j + k] * sg * env;
      }
      j += syl;
    }
    i += len;
    i += Math.round((0.3 + rand() * 0.9) * sampleRate);
  }
  for (let j = 0; j < n; j++) out[j] += bed[j] * gain;
  return out;
}

/**
 * 既知の残響時間で減衰する「話し声の代用」。ルームチェックの検査用。
 *
 * ピンクノイズの塊（0.4〜1.0秒＝1フレーズ）のあとに、振幅が `rt60Sec` 秒で
 * −60dB に達する指数減衰の尾を付け、間（1.0〜1.6秒）を挟んで並べる。
 * 間の長さは、RT60 1.6秒の尾でも 20dB 落ちきる（約 0.53秒）ように取ってある——
 * 推定器が確定値と呼ぶには、20dB 落ちきった減衰が要るため。
 *
 * 暗騒音は声の有効レベルの `snrDb` 下に、ピンクノイズで敷く。
 */
export function decayingTalk(
  seconds: number,
  sampleRate: number,
  rt60Sec: number,
  seed: number,
  { snrDb = 50, rms = 0.05 }: { snrDb?: number; rms?: number } = {},
): Float32Array {
  const rand = rng(seed);
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const decay = Math.log(1000) / rt60Sec;
  let i = 0;
  let part = 0;
  while (i < n) {
    const burstLen = Math.round((0.4 + rand() * 0.6) * sampleRate);
    const gapLen = Math.round((1.0 + rand() * 0.6) * sampleRate);
    const src = pinkNoise(burstLen + gapLen, rms, seed + 200 + part++);
    for (let j = 0; j < burstLen && i + j < n; j++) out[i + j] = src[j];
    for (let j = 0; j < gapLen && i + burstLen + j < n; j++) {
      out[i + burstLen + j] = src[burstLen + j] * Math.exp(-decay * (j / sampleRate));
    }
    i += burstLen + gapLen;
  }
  const bed = pinkNoise(n, rms * Math.pow(10, -snrDb / 20), seed + 1);
  for (let j = 0; j < n; j++) out[j] += bed[j];
  return out;
}

/** 決定的な擬似乱数 (mulberry32)。`rng` と違って [-1, 1) を返す */
export function signedRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

/**
 * 発話バーストと、既知の減衰率を持つ残響尾を並べた信号。
 *
 * 実際のインパルス応答の畳み込みはブラウザテストには重すぎるので、
 * 減衰エンベロープを直接合成して推定器の中核（減衰率の直線近似）を検証する。
 * 振幅は rt60Sec 秒で -60dB に達する。
 */
export function decayingBursts(
  rt60Sec: number,
  opts: {
    bursts?: number; burstSec?: number; pauseSec?: number;
    amp?: number; floorDb?: number; sampleRate?: number;
  } = {},
): Float32Array {
  const {
    bursts = 6, burstSec = 0.4, pauseSec = 0.7, amp = 0.1, floorDb = -60, sampleRate = 16000,
  } = opts;
  const total = Math.floor((burstSec + pauseSec) * bursts * sampleRate);
  const data = new Float32Array(total);
  const rnd = signedRng(12345);
  const decay = Math.log(1000) / rt60Sec; // 振幅が rt60 秒で 1/1000

  let pos = 0;
  for (let b = 0; b < bursts; b++) {
    const burstLen = Math.floor(burstSec * sampleRate);
    for (let i = 0; i < burstLen && pos < total; i++, pos++) data[pos] = amp * rnd();

    const tailLen = Math.floor(pauseSec * sampleRate);
    for (let i = 0; i < tailLen && pos < total; i++, pos++) {
      data[pos] = amp * Math.exp(-decay * (i / sampleRate)) * rnd();
    }
  }

  // 現実的なノイズフロア（デジタル無音と誤検出されない程度）
  const floor = Math.pow(10, floorDb / 20);
  const rnd2 = signedRng(999);
  for (let i = 0; i < total; i++) data[i] += floor * rnd2();
  return data;
}
