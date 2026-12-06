/**
 * ダイナミクスチェックの実測: 会場のスマホで拾った声から、区間ごとの大きさの差・LRA・
 * ピークの出方がどれだけ正しく読めるか。
 *
 *   node validation/dynamics-live.ts
 *
 * 素材: `npm run fetch-corpus -- --source=vctk-files --limit=90`（fixtures/vctk/）。
 * 1話者の文を**前半と後半に分け**（内容が重ならない）、間 0.3〜1.5 秒で並べて
 * 2つの区間を作る。同じ話者・同じ調子・別の内容、が「何も変えていない」の比較になる。
 *
 * 会場は合成残響（指数減衰ノイズ）と暗騒音（ピンクノイズ）。製品と同じ `DynamicsMeter` に
 * 100ms ずつ流し、区間の切れ目で `split()` を呼ぶ（画面で「区切る」を押すのと同じ）。
 *
 * **前半6話者で下限を決め、後半6話者は決めた後に一度だけ測る。**
 *
 * 出力: validation/dynamics-live.md （git管理下）
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { decodeWav } from './lib/wav.ts';
import { fftConvolve } from './lib/dsp.ts';
import { makeRng } from './lib/rng.ts';
import { ROOT } from './lib/paths.ts';
import {
  DynamicsMeter, LRA_DIFF_LU, MIN_SECTION_SEC, SECTION_DIFF_LU, SWELL_DIFF_LU, type SectionStats,
} from '../src/features/dynamics/dynamics.ts';

const DIR = resolve(ROOT, 'fixtures', 'vctk');
const OUT = resolve(ROOT, 'validation', 'dynamics-live.md');
const SR = 16000;
const CHUNK = SR / 10;

const TUNE = ['p234', 'p237', 'p245', 'p248', 'p263', 'p272'];
const HOLDOUT = ['p241', 'p251', 'p260', 'p281', 'p299', 'p305'];

// --------------------------------------------------------------------------
// 素材
// --------------------------------------------------------------------------

function load(path: string): Float32Array {
  const b = readFileSync(path);
  const w = decodeWav(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  if (w.sampleRate !== SR) throw new Error(`${path}: ${w.sampleRate}Hz`);
  return w.samples;
}

function trim(x: Float32Array): Float32Array {
  const win = 320;
  const lv: number[] = [];
  let peak = 0;
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += x[j] * x[j];
    const r = Math.sqrt(s / win);
    lv.push(r);
    if (r > peak) peak = r;
  }
  let a = 0;
  let b = lv.length - 1;
  while (a < b && lv[a] < peak * 0.03) a++;
  while (b > a && lv[b] < peak * 0.03) b--;
  return x.slice(a * win, (b + 1) * win);
}

/** 話者の文の前半（half=0）か後半（half=1）を、間を空けて並べる。繰り返さない */
function talk(spk: string, half: 0 | 1, seed: number, maxSec = Infinity): Float32Array {
  const files = readdirSync(DIR).filter((f) => f.startsWith(`vctk-files-${spk}-`)).sort();
  if (files.length === 0) throw new Error(`素材がありません: ${spk}`);
  const mid = files.length >> 1;
  const mine = half === 0 ? files.slice(0, mid) : files.slice(mid);
  const rng = makeRng(seed);
  const parts: Float32Array[] = [];
  let n = 0;
  for (const f of mine) {
    if (n >= maxSec * SR) break;
    const u = trim(load(resolve(DIR, f)));
    const gap = new Float32Array(Math.round((0.3 + rng() * 1.2) * SR));
    parts.push(u, gap);
    n += u.length + gap.length;
  }
  return concat(...parts).subarray(0, Math.min(n, maxSec * SR));
}

function concat(...xs: Float32Array[]): Float32Array {
  const out = new Float32Array(xs.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of xs) { out.set(x, o); o += x.length; }
  return out;
}

function gain(x: Float32Array, db: number): Float32Array {
  const g = Math.pow(10, db / 20);
  return x.map((v) => v * g);
}

function gaussian(rng: () => number): number {
  const u = rng() || 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

function reverberate(x: Float32Array, rt60: number, drrDb: number, seed: number): Float32Array {
  const rng = makeRng(seed);
  const len = Math.round(rt60 * 1.2 * SR);
  const ir = new Float32Array(len);
  const decay = Math.log(1000) / (rt60 * SR);
  let e = 0;
  for (let i = 1; i < len; i++) { ir[i] = gaussian(rng) * Math.exp(-decay * i); e += ir[i] * ir[i]; }
  const g = Math.pow(10, -drrDb / 20) / Math.sqrt(e);
  for (let i = 1; i < len; i++) ir[i] *= g;
  ir[0] = 1;
  return fftConvolve(x, ir).subarray(0, x.length);
}

function pink(n: number, seed: number): Float32Array {
  const rng = makeRng(seed);
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    const w = gaussian(rng);
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;    b5 = -0.7616 * b5 - w * 0.016898;
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return out;
}

/** 有効音声レベル（50ms フレームのうち p95 から 25dB 以内の平均パワー） */
function activePower(x: Float32Array): number {
  const fr = 800;
  const p: number[] = [];
  for (let i = 0; i + fr <= x.length; i += fr) {
    let s = 0;
    for (let j = i; j < i + fr; j++) s += x[j] * x[j];
    p.push(s / fr);
  }
  const db = p.map((v) => 10 * Math.log10(v + 1e-20));
  const th = [...db].sort((a, b) => a - b)[Math.floor(db.length * 0.95)] - 25;
  const act = p.filter((_, i) => db[i] >= th);
  return act.reduce((a, b) => a + b, 0) / act.length;
}

/**
 * 暗騒音を足す。**基準は声の大きさの固定値**（`refPower`）で、区間ごとに測り直さない——
 * 会場の暗騒音は話者が替わっても同じ大きさで鳴っている。
 */
function withNoise(x: Float32Array, snrDb: number, refPower: number, seed: number): Float32Array {
  const n = pink(x.length, seed);
  let pn = 0;
  for (const v of n) pn += v * v;
  pn /= n.length;
  const g = Math.sqrt(refPower / pn / Math.pow(10, snrDb / 10));
  return x.map((v, i) => v + n[i] * g);
}

/**
 * 簡単なフィードフォワードのコンプレッサー（ログ領域、平滑化したピーク検出）。
 * 閾値は素材自身の 10ms レベルの分布の上側 `share` の位置、比は `ratio`。
 */
function compress(x: Float32Array, ratio: number, share: number, attackMs = 10, releaseMs = 200): Float32Array {
  const fr = SR / 100;
  const lv: number[] = [];
  for (let i = 0; i + fr <= x.length; i += fr) {
    let s = 0;
    for (let j = i; j < i + fr; j++) s += x[j] * x[j];
    lv.push(10 * Math.log10(s / fr + 1e-20));
  }
  const sorted = lv.filter((v) => v > -80).sort((a, b) => a - b);
  const top = sorted[sorted.length - 1];
  const speech = sorted.filter((v) => v > top - 40);
  const T = speech[Math.floor(speech.length * (1 - share))];
  const aA = Math.exp(-1 / (attackMs * SR / 1000));
  const aR = Math.exp(-1 / (releaseMs * SR / 1000));
  let env = -120;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const l = 20 * Math.log10(Math.abs(x[i]) + 1e-9);
    env = l > env ? aA * env + (1 - aA) * l : aR * env + (1 - aR) * l;
    const over = env - T;
    const g = over > 0 ? -over * (1 - 1 / ratio) : 0;
    out[i] = x[i] * Math.pow(10, g / 20);
  }
  return out;
}

// --------------------------------------------------------------------------
// 測定
// --------------------------------------------------------------------------

interface Room { label: string; rt: number; drr: number; snr: number; }

const ROOMS: Room[] = [
  { label: '素の声（暗騒音 60dB 下）', rt: 0, drr: 0, snr: 60 },
  { label: '中ホール（RT60 1.0秒・直達=残響・SNR 25dB）', rt: 1.0, drr: 0, snr: 25 },
  { label: '響くホール（RT60 1.6秒・残響が 3dB 大・SNR 15dB）', rt: 1.6, drr: -3, snr: 15 },
];

/** 区間を順に流し、区切りで split() を呼ぶ。区間ごとの集計を返す */
function measureSections(sections: Float32Array[], room: Room, seed: number, refPower: number): SectionStats[] {
  let x = concat(...sections);
  if (room.rt > 0) x = reverberate(x, room.rt, room.drr, seed);
  x = withNoise(x, room.snr, refPower, seed + 1);
  const bounds: number[] = [];
  let acc = 0;
  for (const s of sections) { acc += s.length; bounds.push(acc); }
  const m = new DynamicsMeter(SR);
  let next = 0;
  for (let i = 0; i + CHUNK <= x.length; i += CHUNK) {
    m.push(x.subarray(i, i + CHUNK));
    if (next < bounds.length - 1 && i + CHUNK >= bounds[next]) { m.split(); next++; }
  }
  return m.state.sections;
}

/** 素の声だけ（会場なし）で1区間を測る。真値として使う */
function truth(x: Float32Array): SectionStats {
  const m = new DynamicsMeter(SR);
  for (let i = 0; i + CHUNK <= x.length; i += CHUNK) m.push(x.subarray(i, i + CHUNK));
  return m.state.sections[0];
}

const f = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d));
const pct = (a: number, n: number) => (n === 0 ? '—' : `${a}/${n}`);
const q = (xs: number[], p: number) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

function report(): void {
  const lines: string[] = [];
  lines.push('# 実測: ダイナミクスチェック（区間の差・LRA・ピーク）');
  lines.push('');
  lines.push('`node validation/dynamics-live.ts` の出力。**この文書は生成物である。**');
  lines.push('');
  lines.push('声は実音声（VCTK）。1話者の文を前半・後半に分けて内容が重ならない2区間を作り、間 0.3〜1.5 秒で並べる。');
  lines.push(`区間の長さは「声 ${MIN_SECTION_SEC} 秒ぶんを少し超えたところ」（短）と「その話者の文を全部」（長、声およそ 150 秒）。`);
  lines.push(`下限は \`SECTION_DIFF_LU = ${SECTION_DIFF_LU}\`、\`LRA_DIFF_LU = ${LRA_DIFF_LU}\`、\`SWELL_DIFF_LU = ${SWELL_DIFF_LU}\`。`);
  lines.push('');
  lines.push('**調整用の6話者で下限を決め、確認用の6話者は決めた後に一度だけ測った。**');
  lines.push('');

  for (const [title, speakers] of [['調整用', TUNE], ['確認用（ホールドアウト）', HOLDOUT]] as const) {
    lines.push(`## ${title}: ${speakers.join(' / ')}`);
    lines.push('');

    const halves = speakers.map((s, i) => ({
      long: [talk(s, 0, 10 + i), talk(s, 1, 20 + i)] as const,
      short: [talk(s, 0, 10 + i, 80), talk(s, 1, 20 + i, 80)] as const,
    }));
    const refPower = (x: Float32Array) => activePower(x);

    // --- 1. 何も変えていない（同じ話者・別の内容）
    lines.push('### 何も変えていない（同じ話者・同じ大きさ・別の内容）');
    lines.push('');
    lines.push('区間1と区間2の中央値の差と LRA の差。**下限を超えた件数が空振り**（違うと言ってはいけない）。');
    lines.push('');
    lines.push('| 会場 | 区間 | 声の秒数（中央値） | \\|中央値の差\\|（p90 / 最大） | 空振り（中央値） | \\|LRA の差\\|（p90 / 最大） | 空振り（LRA） | 山の高さの差（最小〜最大） | 空振り（山） | LRA（中央値） |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    for (const room of ROOMS) {
      for (const len of ['short', 'long'] as const) {
        const dm: number[] = [], dl: number[] = [], ds: number[] = [], sec: number[] = [], lra: number[] = [];
        halves.forEach((h, i) => {
          const [a, b] = h[len];
          const s = measureSections([a, b], room, 300 + i, refPower(a));
          if (s[0].medianLufs === null || s[1].medianLufs === null) return;
          dm.push(Math.abs(s[1].medianLufs - s[0].medianLufs));
          dl.push(Math.abs(s[1].lra! - s[0].lra!));
          ds.push(s[1].swell! - s[0].swell!);
          sec.push(s[0].speechSec, s[1].speechSec);
          lra.push(s[0].lra!, s[1].lra!);
        });
        lines.push(`| ${room.label} | ${len === 'short' ? '短' : '長'} | ${f(q(sec, 0.5), 0)} 秒 | ${f(q(dm, 0.9))} / ${f(q(dm, 1))} LU | ${pct(dm.filter((v) => v >= SECTION_DIFF_LU).length, dm.length)} | ${f(q(dl, 0.9))} / ${f(q(dl, 1))} LU | ${pct(dl.filter((v) => v >= LRA_DIFF_LU).length, dl.length)} | ${f(Math.min(...ds))}〜${f(Math.max(...ds))} LU | ${pct(ds.filter((v) => v <= -SWELL_DIFF_LU).length, ds.length)} | ${f(q(lra, 0.5))} LU |`);
      }
    }
    lines.push('');

    // --- 2. 会場で読み違える量
    lines.push('### 会場で読み違える量（同じ声を、素の声と会場で比べる）');
    lines.push('');
    lines.push('各数値の、会場 − 素の声（中央値 / 最小〜最大）。閾値の目安は上側 30% の位置。');
    lines.push('');
    lines.push('| 会場 | LRA | 声の山の高さ | 閾値の目安（上側30%） | ピーク |');
    lines.push('|---|---|---|---|---|');
    const dryStats = halves.map((h) => truth(h.long[0]));
    for (const room of ROOMS.slice(1)) {
      const dL: number[] = [], dP: number[] = [], dS: number[] = [], dT: number[] = [];
      halves.forEach((h, i) => {
        const s = measureSections([h.long[0]], room, 400 + i, refPower(h.long[0]))[0];
        dL.push(s.lra! - dryStats[i].lra!);
        dP.push(s.peakAbove! - dryStats[i].peakAbove!);
        dS.push(s.swell! - dryStats[i].swell!);
        dT.push(s.thresholdAbove![0] - dryStats[i].thresholdAbove![0]);
      });
      const cell = (v: number[], u: string) => `${f(q(v, 0.5))} ${u}（${f(Math.min(...v))}〜${f(Math.max(...v))}）`;
      lines.push(`| ${room.label} | ${cell(dL, 'LU')} | ${cell(dS, 'LU')} | ${cell(dT, 'LU')} | ${cell(dP, 'dB')} |`);
    }
    lines.push('');

    // --- 3. 話者ごとの差
    lines.push('### 話者ごとの差（区間1と区間2が別の話者）');
    lines.push('');
    lines.push('区間2の話者に利得を掛けて並べる。真値は素の声どうしで測った中央値の差。');
    lines.push('「言えた」は真値が下限以上の組のうち、同じ向きに下限以上と出た割合。「空振り」は真値が下限未満の組で下限以上と出た件数。');
    lines.push('');
    lines.push('| 会場 | 区間 | \\|測定−真値\\|（中央値 / 最大） | 言えた | 空振り |');
    lines.push('|---|---|---|---|---|');
    for (const room of ROOMS) {
      for (const len of ['short', 'long'] as const) {
        const err: number[] = [];
        let hit = 0, should = 0, fa = 0, shouldNot = 0;
        halves.forEach((h, i) => {
          const j = (i + 1) % halves.length;
          for (const g of [0, -4, 6]) {
            const a = h[len][0];
            const b = gain(halves[j][len][1], g);
            const tA = truth(a), tB = truth(b);
            const tr = tB.medianLufs! - tA.medianLufs!;
            const s = measureSections([a, b], room, 500 + i * 7 + g, refPower(a));
            const d = s[1].medianLufs! - s[0].medianLufs!;
            err.push(Math.abs(d - tr));
            if (Math.abs(tr) >= SECTION_DIFF_LU) { should++; if (Math.abs(d) >= SECTION_DIFF_LU && Math.sign(d) === Math.sign(tr)) hit++; }
            else { shouldNot++; if (Math.abs(d) >= SECTION_DIFF_LU) fa++; }
          }
        });
        lines.push(`| ${room.label} | ${len === 'short' ? '短' : '長'} | ${f(q(err, 0.5))} / ${f(q(err, 1))} LU | ${pct(hit, should)} | ${pct(fa, shouldNot)} |`);
      }
    }
    lines.push('');

    // --- 4. コンプの前後
    lines.push('### コンプを入れる前と後（区間1は素のまま、区間2にコンプ）');
    lines.push('');
    lines.push('区間2（同じ話者・別の内容）に、上側 30% に掛かる閾値・比 3:1 / 6:1（アタック 10ms・リリース 200ms）のコンプを掛ける。');
    lines.push('差はどれも区間2 − 区間1（負なら縮んだ）。「言えた」は声の山の高さの差が −下限 以下になった割合。');
    lines.push('LRA は参考（コンプの前後の判定には使わない）。');
    lines.push('');
    lines.push('| 会場 | 比 | 区間 | 真の山の変化（中央値） | 測った山の差（中央値 / 最大） | 言えた | 真の LRA の変化 | 測った LRA の差 |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const room of ROOMS) {
      for (const ratio of [3, 6]) {
        for (const len of ['short', 'long'] as const) {
          const trueS: number[] = [], dS: number[] = [], trueL: number[] = [], dL: number[] = [];
          let hit = 0;
          halves.forEach((h, i) => {
            const [a, b] = h[len];
            const bc = compress(b, ratio, 0.3);
            const tb = truth(b), tc = truth(bc);
            trueS.push(tc.swell! - tb.swell!);
            trueL.push(tc.lra! - tb.lra!);
            const s = measureSections([a, bc], room, 600 + i, refPower(a));
            const v = s[1].swell! - s[0].swell!;
            dS.push(v);
            dL.push(s[1].lra! - s[0].lra!);
            if (v <= -SWELL_DIFF_LU) hit++;
          });
          lines.push(`| ${room.label} | ${ratio}:1 | ${len === 'short' ? '短' : '長'} | ${f(q(trueS, 0.5))} LU | ${f(q(dS, 0.5))} / ${f(Math.max(...dS))} LU | ${pct(hit, dS.length)} | ${f(q(trueL, 0.5))} LU | ${f(q(dL, 0.5))} LU |`);
        }
      }
    }
    lines.push('');
  }

  writeFileSync(OUT, lines.join('\n'));
  console.log(`書き出し: ${OUT}`);
}

if (!existsSync(DIR) || readdirSync(DIR).length === 0) {
  console.error(`素材がありません: ${DIR}`);
  console.error('npm run fetch-corpus -- --source=vctk-files --limit=90');
  process.exit(1);
}
report();
