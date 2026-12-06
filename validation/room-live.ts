/**
 * ルームチェックの実測: 会場で鳴っている話し声から、残響時間と SNR（全体・帯域ごと）をどれだけ当てられるか。
 *
 *   node validation/room-live.ts            # 決めた窓で、調整用・確認用の両方を測って md を書く
 *   node validation/room-live.ts --sweep    # 調整用の話者だけで窓の長さを振る（md は書かない）
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`（fixtures/vctk/）。
 * 同じ話者の文を間 0.3〜1.5 秒で2分ぶん並べ、合成の残響（指数減衰のノイズ）を畳み込む。
 *
 * 会場が音質チェックの検証（会議室、RT60 0.2〜1.0秒）と違う点を条件にする:
 *  - 残響時間 0.6〜2.0秒（講義室〜ホール）
 *  - 客席の位置。直接音と残響音が同じ大きさの席（DRR 0dB）と、残響音が 6dB 大きい
 *    後ろの席（DRR −6dB）
 *  - 暗騒音。ピンクノイズを声の有効レベルの 25dB 下・15dB 下に敷く
 *
 * **前半6話者で窓の長さを決め、後半6話者は決めた後に一度だけ測る。**
 * 製品と同じ `RoomMeter` に 100ms ずつ流し、窓が埋まった後の解析をすべて数える。
 *
 * 出力: validation/room-live.md （git管理下）
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ROOT, parseArgs } from './lib/paths.ts';
import { HOLDOUT_SPEAKERS, TUNE_SPEAKERS, VCTK_SR, joinUtterances, requireVctk, speakerFiles } from './lib/vctk.ts';
import { activePower, addNoise, pinkNoise as pink, reverberate as reverb, roomImpulseResponse } from './lib/room-sim.ts';
import { MOD_FREQS_HZ, STI_BANDS_HZ, estimateSti, impulseResponseMtf, rateSti, statisticalMtf, stiFromMtf } from '../src/lib/acoustics/sti.ts';
import { fftConvolve } from './lib/dsp.ts';
import { ROOM_WINDOW_SEC, RoomMeter } from '../src/features/room/room.ts';
import { BAND_SNR_CALL_DB, BAND_SNR_MAX_DB } from '../src/features/room/band-snr.ts';
import { BiquadCascade, bandpassRbj, highpassRbj, lowpassRbj, type Biquad } from '../src/lib/dsp/biquad.ts';
import { estimateReverb, estimateSnr, separateActiveFrames, snrFrameSize } from '../src/lib/speech/estimators.ts';
import { wadaSnr } from '../src/lib/speech/wada.ts';
import { formatOctaveBand } from '../src/lib/dsp/octave.ts';

const OUT = resolve(ROOT, 'validation', 'room-live.md');
const SR = VCTK_SR;
const CHUNK = SR / 10;
const DURATION_SEC = 120;

const TUNE = [...TUNE_SPEAKERS];
const HOLDOUT = [...HOLDOUT_SPEAKERS];
const RT60S = [0.6, 1.0, 1.4, 2.0];
const DRRS = [0, -6];

// --------------------------------------------------------------------------
// 素材
// --------------------------------------------------------------------------



function lecture(spk: string, seed: number): Float32Array {
  return joinUtterances(speakerFiles(spk), DURATION_SEC, seed);
}

const reverberate = (x: Float32Array, rt60: number, drrDb: number, seed: number): Float32Array =>
  reverb(x, rt60, drrDb, seed, SR);





/** 暗騒音を足す。null は「暗騒音なし」だが、デジタルの無音にはしない（声の 60dB 下） */
function withNoise(x: Float32Array, snrDb: number | null, seed: number): Float32Array {
  return addNoise(x, snrDb ?? 60, activePower(x), seed);
}

// --------------------------------------------------------------------------
// 測定
// --------------------------------------------------------------------------

interface Readings { rt: (number | null)[]; confident: boolean[]; snr: (number | null)[]; }

function readAll(x: Float32Array, windows: number[]): Map<number, Readings> {
  const meters = windows.map((w) => ({ w, m: new RoomMeter(SR, { windowSec: w }), r: { rt: [], confident: [], snr: [] } as Readings }));
  for (let i = 0; i + CHUNK <= x.length; i += CHUNK) {
    const chunk = x.subarray(i, i + CHUNK);
    for (const o of meters) {
      if (o.m.push(chunk) && o.m.state.windowRemainingSec === 0) {
        o.r.rt.push(o.m.state.rt60Sec);
        o.r.confident.push(o.m.state.rt60Confident);
        o.r.snr.push(o.m.state.snrDb);
      }
    }
  }
  return new Map(meters.map((o) => [o.w, o.r]));
}

interface Cell { measured: number; confidentShare: number; maeConfident: number | null; maeAll: number | null; worstConfident: number | null; }

function summarize(rs: Readings[], truth: number): Cell {
  let n = 0, measured = 0, conf = 0;
  const errC: number[] = [];
  const errA: number[] = [];
  for (const r of rs) {
    for (let i = 0; i < r.rt.length; i++) {
      n++;
      const v = r.rt[i];
      if (v === null) continue;
      measured++;
      errA.push(Math.abs(v - truth));
      if (r.confident[i]) { conf++; errC.push(Math.abs(v - truth)); }
    }
  }
  const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    measured: measured / n, confidentShare: conf / n,
    maeConfident: mean(errC), maeAll: mean(errA),
    worstConfident: errC.length ? Math.max(...errC) : null,
  };
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const f = (v: number | null, d = 2) => (v === null ? '—' : v.toFixed(d));

function signalsFor(speakers: string[], rt: number, drr: number, snr: number | null): Float32Array[] {
  return speakers.map((s, i) => withNoise(reverberate(lecture(s, 100 + i), rt, drr, 50 + i), snr, 900 + i));
}

// --------------------------------------------------------------------------
// 帯域ごとの SNR
// --------------------------------------------------------------------------

/** RBJ のローパス・ハイパス（暗騒音の色付け用） */
const rbj = (kind: 'lp' | 'hp', f0: number): Biquad => (kind === 'lp' ? lowpassRbj(f0, SR) : highpassRbj(f0, SR));

interface NoiseKind { label: string; color: (x: Float32Array) => Float32Array; snr: number; }

/**
 * 暗騒音の種類。全体の SNR は同じでも、帯域ごとの SNR が違う。
 * 空調・換気の低い唸りは低い帯域だけを覆い、全体の SNR は良く見える——帯域で言う理由。
 */
const NOISE_KINDS: NoiseKind[] = [
  { label: 'ピンクノイズ（全帯域）', color: (x) => x, snr: 20 },
  { label: '低い唸り（空調・換気、200Hz 以下）', color: (x) => new BiquadCascade([rbj('lp', 200), rbj('lp', 200), rbj('lp', 200)]).process(x), snr: 10 },
  { label: '高いシャー音（ファン・機器、2kHz 以上）', color: (x) => new BiquadCascade([rbj('hp', 2000), rbj('hp', 2000)]).process(x), snr: 15 },
];

/** 帯域ごとの真値: 声だけ・暗騒音だけを同じフィルタに通し、声は有音フレームで平均 */
function bandTruth(speech: Float32Array, noise: Float32Array, bands: number[]): number[] {
  const fs = snrFrameSize(SR);
  const frames: number[] = [];
  for (let i = 0; i + fs <= speech.length; i += fs) {
    let e = 0;
    for (let j = i; j < i + fs; j++) e += speech[j] * speech[j];
    frames.push(Math.sqrt(e / fs));
  }
  const active = separateActiveFrames(frames);
  return bands.map((c) => {
    const bp = bandpassRbj(c, Math.SQRT2, SR);
    const s = new BiquadCascade([bp, bp]).process(speech);
    const n = new BiquadCascade([bp, bp]).process(noise);
    let sA = 0, nA = 0, sN = 0;
    for (let k = 0; k < frames.length; k++) {
      if (!active[k]) continue;
      for (let j = k * fs; j < (k + 1) * fs; j++) sA += s[j] * s[j];
      nA += fs;
    }
    for (const v of n) sN += v * v;
    return 10 * Math.log10((sA / nA) / (sN / n.length));
  });
}

function bandReport(lines: string[], speakers: readonly string[]): void {
  lines.push('### 帯域ごとの SNR（RT60 1.0秒・DRR 0dB に色の付いた暗騒音を敷く）');
  lines.push('');
  lines.push('真値は、声だけ・暗騒音だけを同じ帯域フィルタに通した比（声は有音フレームで平均）。');
  lines.push(`表示は ${BAND_SNR_MAX_DB}dB で頭打ちにするので、誤差も真値を ${BAND_SNR_MAX_DB}dB で頭打ちにして比べた。`);
  lines.push(`「言えた」は真値が ${BAND_SNR_CALL_DB}dB 未満の帯域のうち、測定でも ${BAND_SNR_CALL_DB}dB 未満と出た割合。`);
  lines.push(`「空振り」は真値が ${BAND_SNR_CALL_DB + 3}dB 以上の帯域で、${BAND_SNR_CALL_DB}dB 未満と出た件数（境界のすぐ上は数えない）。`);
  lines.push('');
  lines.push('| 暗騒音 | 帯域 | 真値（中央値） | \\|測定−真値\\|（中央値 / 最大） | 言えた | 空振り |');
  lines.push('|---|---|---|---|---|---|');
  for (const kind of NOISE_KINDS) {
    const per = new Map<number, { truth: number[]; err: number[]; hit: number; should: number; fa: number; shouldNot: number }>();
    speakers.forEach((spk, i) => {
      const speech = reverberate(lecture(spk, 100 + i), 1.0, 0, 50 + i);
      const raw = kind.color(pink(speech.length, 900 + i));
      let pn = 0;
      for (const v of raw) pn += v * v;
      pn /= raw.length;
      const g = Math.sqrt(activePower(speech) / pn / Math.pow(10, kind.snr / 10));
      const noise = raw.map((v) => v * g);
      const mixed = speech.map((v, k) => v + noise[k]);
      const m = new RoomMeter(SR);
      const reads: (number | null)[][] = [];
      for (let k = 0; k + CHUNK <= mixed.length; k += CHUNK) {
        if (m.push(mixed.subarray(k, k + CHUNK)) && m.state.windowRemainingSec === 0) reads.push(m.state.bandSnrDb);
      }
      const bands = m.state.bands;
      const truth = bandTruth(speech, noise, bands);
      bands.forEach((c, b) => {
        if (!per.has(c)) per.set(c, { truth: [], err: [], hit: 0, should: 0, fa: 0, shouldNot: 0 });
        const o = per.get(c)!;
        o.truth.push(truth[b]);
        for (const r of reads) {
          const v = r[b];
          if (v === null) continue;
          // 表示は上限で頭打ちにするので、誤差も真値を上限で頭打ちにして比べる
          o.err.push(Math.abs(v - Math.min(truth[b], BAND_SNR_MAX_DB)));
          if (truth[b] < BAND_SNR_CALL_DB) { o.should++; if (v < BAND_SNR_CALL_DB) o.hit++; }
          else if (truth[b] >= BAND_SNR_CALL_DB + 3) { o.shouldNot++; if (v < BAND_SNR_CALL_DB) o.fa++; }
        }
      });
    });
    for (const [c, o] of per) {
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
      lines.push(`| ${kind.label} | ${formatOctaveBand(c)} | ${f(med(o.truth), 1)} dB | ${f(o.err.length ? med(o.err) : null, 1)} / ${f(o.err.length ? Math.max(...o.err) : null, 1)} dB | ${o.should ? `${o.hit}/${o.should}` : '—'} | ${o.shouldNot ? `${o.fa}/${o.shouldNot}` : '—'} |`);
    }
  }
  lines.push('');
}

// --------------------------------------------------------------------------
// 明瞭度の目安（STI）#28
// --------------------------------------------------------------------------

/**
 * 真の STI: 部屋のインパルス応答から間接法で変調度を求め、帯域ごとの真の SNR で薄める
 * （IEC 60268-16 の間接法。マスキングと聴こえの閾値の補正は、推定と同じく入れない）。
 * 合成の応答は周波数によらず同じ減衰なので、応答は帯域で絞らずに使う。8k 帯は素材が 16kHz で
 * 測れないので、推定と同じく 4k 帯の SNR を使う（この仮定そのものはここでは確かめられない）。
 */
function trueSti(ir: Float32Array, bands: number[], snr: number[]): number {
  const snrAt = (hz: number) => snr[bands.indexOf(hz === 8000 ? 4000 : hz)];
  return stiFromMtf(STI_BANDS_HZ.map((hz) => MOD_FREQS_HZ.map((f) => impulseResponseMtf(ir, SR, snrAt(hz), f))));
}

/** 統計的なモデルに真の残響時間と真の SNR を入れた値（モデルそのものの誤差を見るため） */
function modelSti(rt: number, bands: number[], snr: number[]): number {
  const snrAt = (hz: number) => snr[bands.indexOf(hz === 8000 ? 4000 : hz)];
  return stiFromMtf(STI_BANDS_HZ.map((hz) => MOD_FREQS_HZ.map((f) => statisticalMtf(rt, snrAt(hz), f))));
}

const STI_NOISES: { label: string; kind: number }[] = [
  { label: 'ピンク SNR 20dB', kind: 0 },
  { label: '低い唸り SNR 10dB', kind: 1 },
  { label: '高いシャー音 SNR 15dB', kind: 2 },
];

function stiReport(lines: string[], speakers: readonly string[]): void {
  lines.push('### 明瞭度の目安（STI）');
  lines.push('');
  lines.push('真値は部屋のインパルス応答から間接法で求めた STI（直接音を含む）。「モデル」は統計的な部屋のモデルに');
  lines.push('真の残響時間と真の SNR を入れた値で、直接音を数えないぶんの差だけを見る。「推定」は画面と同じく、');
  lines.push('測った残響時間と帯域ごとの SNR から出した値（窓が埋まった後、値が出た最後の解析）。暗騒音があると残響時間は');
  lines.push('確定値になりにくい（減衰が 20dB 落ちきる前に暗騒音に埋まる）ので、参考値の残響時間でも計算し、確定値だった件数を別に数えた。');
  lines.push('「区分一致」は IEC 60268-16 の区分（悪い／不十分／まあまあ／良い／優秀）が真値と同じだった割合、');
  lines.push('「高すぎ」は推定が真値より 0.05 以上高かった件数（実際より聞き取れると言う、危ない向き）。');
  lines.push('');
  lines.push('| 残響 | DRR | 暗騒音 | 真の STI（中央値） | モデル − 真値（中央値） | 推定 − 真値（中央値 / 最小〜最大） | 区分一致 | 高すぎ | 出せなかった | 残響時間が確定値 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null);
  for (const rt of [0.6, 1.0, 1.4, 2.0]) for (const drr of [0, -6]) for (const nz of STI_NOISES) {
    const truths: number[] = [], modelErr: number[] = [], estErr: number[] = [];
    let agree = 0, over = 0, missing = 0, confident = 0;
    speakers.forEach((spk, i) => {
      const ir = roomImpulseResponse(rt, drr, 50 + i, SR);
      const speech = fftConvolve(lecture(spk, 100 + i), ir).subarray(0, DURATION_SEC * SR);
      const kind = NOISE_KINDS[nz.kind];
      const raw = kind.color(pink(speech.length, 900 + i));
      let pn = 0;
      for (const v of raw) pn += v * v;
      pn /= raw.length;
      const g = Math.sqrt(activePower(speech) / pn / Math.pow(10, kind.snr / 10));
      const noise = raw.map((v) => v * g);
      const mixed = speech.map((v, k) => v + noise[k]);
      const m = new RoomMeter(SR);
      let last: number | null = null;
      let lastConfident = false;
      for (let k = 0; k + CHUNK <= mixed.length; k += CHUNK) {
        if (!m.push(mixed.subarray(k, k + CHUNK)) || m.state.windowRemainingSec > 0) continue;
        const st = m.state;
        if (st.rt60Sec === null) continue;
        const v = estimateSti(st.rt60Sec, st.bands, st.bandSnrDb);
        if (v !== null) { last = v; lastConfident = st.rt60Confident; }
      }
      const bands = m.state.bands;
      const snr = bandTruth(speech, noise, bands);
      const t = trueSti(ir, bands, snr);
      truths.push(t);
      modelErr.push(modelSti(rt, bands, snr) - t);
      if (last === null) { missing++; return; }
      estErr.push(last - t);
      if (lastConfident) confident++;
      if (rateSti(last) === rateSti(t)) agree++;
      if (last - t >= 0.05) over++;
    });
    const n = speakers.length - missing;
    lines.push(`| ${rt.toFixed(1)} 秒 | ${drr} dB | ${nz.label} | ${f(med(truths), 2)} | ${f(med(modelErr), 2)} | ${f(med(estErr), 2)} / ${estErr.length ? `${f(Math.min(...estErr), 2)}〜${f(Math.max(...estErr), 2)}` : '—'} | ${n ? `${agree}/${n}` : '—'} | ${over} | ${missing}/${speakers.length} | ${n ? `${confident}/${n}` : '—'} |`);
  }
  lines.push('');
}

function sweep(): void {
  const windows = [20, 30, 45, 60];
  console.log('調整用の話者で窓を振る（暗騒音なし）。各セル: 測れた割合 / 確定の割合 / 確定値のMAE[秒] / 確定値の最悪[秒]');
  for (const rt of RT60S) for (const drr of DRRS) {
    const per = signalsFor(TUNE, rt, drr, null).map((x) => readAll(x, windows));
    const cells = windows.map((w) => { const c = summarize(per.map((m) => m.get(w)!), rt); return `${w}s ${pct(c.measured)}/${pct(c.confidentShare)}/${f(c.maeConfident)}/${f(c.worstConfident)}`; });
    console.log(`RT${rt} DRR${drr} | ${cells.join(' | ')}`);
  }
}

function report(): void {
  const lines: string[] = [];
  lines.push('# 実測: ルームチェックが会場の話し声から残響時間と SNR をどれだけ当てるか');
  lines.push('');
  lines.push('`node validation/room-live.ts` の出力。**この文書は生成物である。**');
  lines.push('');
  lines.push(`声は実音声（VCTK、同じ話者の文を間 0.3〜1.5 秒で ${DURATION_SEC / 60} 分ぶん）。残響は合成（指数減衰のノイズ）。`);
  lines.push(`窓は \`ROOM_WINDOW_SEC = ${ROOM_WINDOW_SEC}\` 秒。窓が埋まった後、2秒ごとの解析をすべて数えた。`);
  lines.push('**調整用の6話者で窓の長さを決め、確認用の6話者は決めた後に一度だけ測った。**');
  lines.push('');
  lines.push('DRR は直接音と残響音のエネルギー比。0dB は直接音と残響音が同じ大きさの席、−6dB は残響音のほうが大きい後ろの席。');
  lines.push('');

  for (const [title, speakers] of [['調整用', TUNE], ['確認用（ホールドアウト）', HOLDOUT]] as const) {
    lines.push(`## ${title}: ${speakers.join(' / ')}`);
    lines.push('');
    lines.push('### 残響時間（暗騒音なし）');
    lines.push('');
    lines.push('| 真の RT60 | DRR | 値が出た割合 | 確定値の割合 | 確定値の平均誤差 | 確定値の最悪 | 参考値を含む平均誤差 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const rt of RT60S) for (const drr of DRRS) {
      const rs = signalsFor([...speakers], rt, drr, null).map((x) => readAll(x, [ROOM_WINDOW_SEC]).get(ROOM_WINDOW_SEC)!);
      const c = summarize(rs, rt);
      lines.push(`| ${rt.toFixed(1)} 秒 | ${drr} dB | ${pct(c.measured)} | ${pct(c.confidentShare)} | ${f(c.maeConfident)} 秒 | ${f(c.worstConfident)} 秒 | ${f(c.maeAll)} 秒 |`);
    }
    lines.push('');
    lines.push('### SNR（RT60 1.0秒・DRR 0dB に暗騒音を敷く）');
    lines.push('');
    lines.push('真値は「残響込みの声の有効レベル ÷ 暗騒音」。推定器は無音区間を暗騒音とみなすので、');
    lines.push('残響の長い部屋では間が残響で埋まり、低めに出る側に外れうる。');
    lines.push('');
    lines.push('| 真の SNR | 値が出た割合 | 推定の中央値 | 平均誤差 | 最悪 |');
    lines.push('|---|---|---|---|---|');
    for (const snr of [25, 15]) {
      const rs = signalsFor([...speakers], 1.0, 0, snr).map((x) => readAll(x, [ROOM_WINDOW_SEC]).get(ROOM_WINDOW_SEC)!);
      const vals = rs.flatMap((r) => r.snr).filter((v): v is number => v !== null);
      const all = rs.flatMap((r) => r.snr).length;
      const err = vals.map((v) => Math.abs(v - snr));
      const sorted = [...vals].sort((a, b) => a - b);
      lines.push(`| ${snr} dB | ${pct(vals.length / all)} | ${f(sorted[sorted.length >> 1] ?? null, 1)} dB | ${f(err.length ? err.reduce((a, b) => a + b, 0) / err.length : null, 1)} dB | ${f(err.length ? Math.max(...err) : null, 1)} dB |`);
    }
    lines.push('');
    bandReport(lines, speakers);
    stiReport(lines, speakers);
  }
  writeFileSync(OUT, lines.join('\n'));
  console.log(`書き出し: ${OUT}`);
}

// --------------------------------------------------------------------------
// WADA-SNR との突き合わせ（#28 の候補3）
// --------------------------------------------------------------------------

/**
 * 画面と同じ 60 秒の窓を 10 秒ずつずらし、今の推定（無音区間を暗騒音とみなす）と、
 * 雑音のパワーだけを WADA-SNR から取った推定を並べる。WADA は全区間の比を返すので、
 * 声の有効レベル（有音フレームの観測パワー）は今の推定と共通にして、雑音だけを差し替える。
 */
function wadaReport(speakers: string[]): void {
  const win = ROOM_WINDOW_SEC * SR;
  console.log(`話者: ${speakers.join(' / ')}`);
  console.log('| 真の RT60 | DRR | 真の SNR | 今: 偏り / 平均誤差 / 最悪 | WADA: 偏り / 平均誤差 / 最悪 | WADA だけの SNR（全区間）の中央値 |');
  for (const rt of RT60S) for (const drr of DRRS) for (const snr of [25, 15]) {
    const cur: number[] = [], wad: number[] = [], raw: number[] = [];
    for (const x of signalsFor(speakers, rt, drr, snr)) {
      for (let end = win; end <= x.length; end += 10 * SR) {
        const w = x.subarray(end - win, end);
        const rev = estimateReverb(w, SR);
        const e = estimateSnr(w, SR, rev.rt60Sec);
        const wd = wadaSnr(w);
        if (e.snrDb === null || wd === null) continue;
        cur.push(e.snrDb - snr);
        const activeObs = e.speechRms ** 2 + e.noiseFloorRms ** 2;
        wad.push(10 * Math.log10(Math.max(activeObs - wd.noisePower, 1e-20) / wd.noisePower) - snr);
        raw.push(wd.snrDb);
      }
    }
    const stat = (a: number[]) => {
      const bias = a.reduce((p, q) => p + q, 0) / a.length;
      const mae = a.reduce((p, q) => p + Math.abs(q), 0) / a.length;
      const worst = Math.max(...a.map(Math.abs));
      return `${bias >= 0 ? '+' : ''}${bias.toFixed(1)} / ${mae.toFixed(1)} / ${worst.toFixed(1)}`;
    };
    const med = [...raw].sort((p, q) => p - q)[raw.length >> 1];
    console.log(`| ${rt} 秒 | ${drr} dB | ${snr} dB | ${stat(cur)} | ${stat(wad)} | ${med.toFixed(1)} dB |`);
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.wada === true) { requireVctk(); wadaReport(args.holdout === true ? HOLDOUT : TUNE); process.exit(0); }
requireVctk();
if (args.sweep === true) sweep(); else report();
