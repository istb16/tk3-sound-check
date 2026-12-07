/**
 * 話者の交代の検出（#28 の候補4）。
 *
 *   node validation/speaker-change.ts            調整用の6話者で λ と窓を振る
 *   node validation/speaker-change.ts --holdout  確認用の6話者で、決めた値を一度だけ測る
 *
 * 素材（VCTK）:
 *   - 続き: 同じ話者の 180 秒。言えば空振り
 *   - 交代: 話者 A の 60 秒 + 話者 B の 60 秒（すべての順序の組）。B は A と同じ有効レベルにそろえる
 *     （PA の音量は人が替わっても同じにする前提）。交代から 20 秒以内に言えば検出、
 *     交代より前に言えば空振り
 * 部屋: 素の声と、ホール（RT60 1.0 秒・DRR 0dB・暗騒音 SNR 25dB）。交代の後に部屋を通す
 * （同じ部屋・同じマイク）。
 */
import { parseArgs } from './lib/paths.ts';
import { HOLDOUT_SPEAKERS, TUNE_SPEAKERS, VCTK_SR, joinUtterances, requireVctk, speakerFiles } from './lib/vctk.ts';
import { activePower, addNoise, reverberate } from './lib/room-sim.ts';
import { BiquadCascade, highpassRbj } from '../src/lib/dsp/biquad.ts';
import { SPEAKER_CONFIRM, SPEAKER_RANGE_DB, SPEAKER_LAMBDA, SPEAKER_WINDOW_SEC, SpeakerChangeDetector } from '../src/lib/speech/speaker-change.ts';

const SR = VCTK_SR;
const CHUNK = SR / 10;
const HIT_WITHIN_SEC = 20;

type Room = 'dry' | 'hall';
const ROOMS: Room[] = ['dry', 'hall'];

function inRoom(x: Float32Array, room: Room, seed: number): Float32Array {
  if (room === 'dry') return addNoise(x, 60, activePower(x), seed);
  const y = reverberate(x, 1.0, 0, seed, SR);
  return addNoise(y, 25, activePower(y), seed + 1);
}

function concat(a: Float32Array, b: Float32Array): Float32Array {
  const g = Math.sqrt(activePower(a) / activePower(b));
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  for (let i = 0; i < b.length; i++) out[a.length + i] = b[i] * g;
  return out;
}

let lastStarts: number[] = [];
function detect(x: Float32Array, opts: { windowSec: number; lambda: number; confirm: number; rangeDb?: number; firstCep?: number }): number[] {
  const d = new SpeakerChangeDetector(SR, opts);
  for (let i = 0; i + CHUNK <= x.length; i += CHUNK) d.push(x.subarray(i, i + CHUNK));
  lastStarts = [...d.changeStarts];
  return d.changes;
}

/** 同じ話者のまま、90 秒で操作だけ変える（言えば空振り） */
function operated(x: Float32Array, kind: 'level' | 'lowcut'): Float32Array {
  const at = 90 * SR;
  const out = Float32Array.from(x);
  if (kind === 'level') {
    for (let i = at; i < out.length; i++) out[i] *= 2; // +6dB
  } else {
    // マイクから離れる・ローカットを入れたときの低域の変化（200Hz・2段）
    const f = new BiquadCascade([highpassRbj(200, SR), highpassRbj(200, SR)]);
    out.set(f.process(x.subarray(at)), at);
  }
  return out;
}

interface Result { falseLevel: number; falseLowcut: number; falseSame: number; sameHours: number; hits: number; pairs: number; falsePre: number; latencies: number[]; startErr: number[]; missed: string[]; }

function evaluate(speakers: readonly string[], room: Room, opts: { windowSec: number; lambda: number; confirm: number; rangeDb?: number; firstCep?: number }, cache: Map<string, Float32Array>): Result {
  const r: Result = { falseLevel: 0, falseLowcut: 0, falseSame: 0, sameHours: 0, hits: 0, pairs: 0, falsePre: 0, latencies: [], startErr: [], missed: [] };
  const get = (key: string, make: () => Float32Array) => {
    if (!cache.has(key)) cache.set(key, make());
    return cache.get(key)!;
  };
  speakers.forEach((s, i) => {
    const x = get(`same-${s}-${room}`, () => inRoom(joinUtterances(speakerFiles(s), 180, 10 + i), room, 70 + i));
    r.falseSame += detect(x, opts).length;
    r.falseLevel += detect(operated(x, 'level'), opts).length;
    r.falseLowcut += detect(operated(x, 'lowcut'), opts).length;
    r.sameHours += x.length / SR / 3600;
  });
  speakers.forEach((a, i) => speakers.forEach((b, j) => {
    if (a === b) return;
    const x = get(`pair-${a}-${b}-${room}`, () => {
      const xa = joinUtterances(speakerFiles(a), 60, 20 + i);
      const xb = joinUtterances([...speakerFiles(b)].reverse(), 60, 40 + j);
      return inRoom(concat(xa, xb), room, 80 + i * 10 + j);
    });
    const change = 60;
    const c = detect(x, opts);
    r.pairs++;
    if (c.some((t) => t < change)) r.falsePre++;
    const k = c.findIndex((t) => t >= change && t <= change + HIT_WITHIN_SEC);
    const hit = k >= 0 ? c[k] : undefined;
    if (hit !== undefined) { r.hits++; r.latencies.push(hit - change); r.startErr.push(lastStarts[k] - change); } else r.missed.push(`${a}→${b}`);
  }));
  return r;
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const med = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1].toFixed(1) : '—'; };

function line(label: string, room: Room, r: Result): string {
  return `| ${label} | ${room === 'dry' ? '素の声' : 'ホール'} | ${r.falseSame}（${(r.falseSame / r.sameHours).toFixed(1)}/時） | ${r.falseLevel} / ${r.falseLowcut} | ${r.falsePre}/${r.pairs} | ${pct(r.hits / r.pairs)}（${r.hits}/${r.pairs}） | ${med(r.latencies)} / ${r.latencies.length ? Math.max(...r.latencies).toFixed(1) : '—'} | ${med(r.startErr)} / ${r.startErr.length ? Math.max(...r.startErr.map(Math.abs)).toFixed(1) : '—'} |`;
}

const HEAD = '| 設定 | 部屋 | 続きで言った回数 | 同じ話者で +6dB / ローカット | 交代の前に言った組 | 交代を言えた組 | 遅れ 中央 / 最悪[秒] | 戻る位置のずれ 中央 / 最悪[秒] |\n|---|---|---|---|---|---|---|---|';

const args = parseArgs(process.argv.slice(2));
requireVctk();
const cache = new Map<string, Float32Array>();
if (args.holdout === true) {
  const opts = { windowSec: SPEAKER_WINDOW_SEC, lambda: SPEAKER_LAMBDA, confirm: SPEAKER_CONFIRM, rangeDb: SPEAKER_RANGE_DB };
  console.log(`確認用: ${HOLDOUT_SPEAKERS.join(' / ')}`);
  console.log(HEAD);
  for (const room of ROOMS) {
    const r = evaluate(HOLDOUT_SPEAKERS, room, opts, cache);
    console.log(line(`幅 ${opts.rangeDb}dB 窓 ${opts.windowSec}秒 λ=${opts.lambda} ×${opts.confirm}`, room, r));
    if (r.missed.length) console.log(`  言えなかった組: ${r.missed.join(', ')}`);
  }
} else {
  console.log(`調整用: ${TUNE_SPEAKERS.join(' / ')}`);
  console.log(HEAD);
  const wins = (args.windows as string | undefined)?.split(',').map(Number) ?? [3, 4, 6];
  const lams = (args.lambdas as string | undefined)?.split(',').map(Number) ?? [1, 1.5, 2, 3];
  const ranges = (args.ranges as string | undefined)?.split(',').map(Number) ?? [25];
  const confirms = (args.confirms as string | undefined)?.split(',').map(Number) ?? [1, 2];
  const firsts = (args.firsts as string | undefined)?.split(',').map(Number) ?? [1];
  for (const firstCep of firsts) for (const rangeDb of ranges) for (const windowSec of wins) for (const lambda of lams) for (const confirm of confirms) {
    for (const room of ROOMS) {
      console.log(line(`c${firstCep}〜 幅 ${rangeDb}dB 窓 ${windowSec}秒 λ=${lambda} ×${confirm}`, room, evaluate(TUNE_SPEAKERS, room, { windowSec, lambda, confirm, rangeDb, firstCep }, cache)));
    }
  }
}
