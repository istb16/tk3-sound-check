/**
 * 残響時間: 減衰の最尤推定と今の推定器を同じ減衰区間で比べる（#28 の候補5）。
 *
 *   node validation/room-rt60-ml.ts            調整用の6話者
 *   node validation/room-rt60-ml.ts --holdout  確認用の6話者（決めた後に一度だけ）
 *
 * 素材は room-live.ts と同じ（VCTK の話し声 2 分に合成の残響）。
 * A. 減衰イベントごとに、落差の深さで分けて誤差を見る
 * B. 画面と同じ 60 秒の窓で、確定値の出る割合と誤差を見る。最尤推定の効果と「確定の条件を
 *    緩めた効果」を分けるため、今の推定器で条件だけ緩めたものも並べる
 */
import { parseArgs } from './lib/paths.ts';
import { HOLDOUT_SPEAKERS, TUNE_SPEAKERS, VCTK_SR, joinUtterances, requireVctk, speakerFiles } from './lib/vctk.ts';
import { activePower, addNoise, reverberate as reverb } from './lib/room-sim.ts';
import { estimateReverb } from '../src/lib/speech/estimators.ts';
import { mlDecayRt60 } from '../src/lib/acoustics/rt60-ml.ts';
import { ROOM_WINDOW_SEC } from '../src/features/room/room.ts';

const SR = VCTK_SR;
const RT60S = [0.6, 1.0, 1.4, 2.0];
const DRRS = [0, -6];

function signal(spk: string, i: number, rt: number, drr: number): Float32Array {
  const x = reverb(joinUtterances(speakerFiles(spk), 120, 100 + i), rt, drr, 50 + i, SR);
  return addNoise(x, 60, activePower(x), 900 + i);
}

const median = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : null; };
const mae = (a: number[]) => (a.length ? a.reduce((p, q) => p + Math.abs(q), 0) / a.length : null);
const bias = (a: number[]) => (a.length ? a.reduce((p, q) => p + q, 0) / a.length : null);
const f = (v: number | null, d = 2) => (v === null ? '—' : (v >= 0 && d === 2 && v !== Math.abs(v) ? '' : '') + v.toFixed(d));
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

interface Rule { label: string; pick: (r: ReturnType<typeof estimateReverb>, ml: (number | null)[]) => { v: number | null; conf: boolean }; }

const t20 = (r: ReturnType<typeof estimateReverb>) => r.perEventDropDb.filter((d) => d >= 20).length;
const RULES: Rule[] = [
  { label: '今（直線・4件以上かつ20dB 1件以上）', pick: (r) => ({ v: r.rt60Sec, conf: r.confident }) },
  { label: '直線・4件以上（20dB を問わない）', pick: (r) => ({ v: r.rt60Sec, conf: r.events >= 4 }) },
  { label: '最尤・4件以上かつ20dB 1件以上', pick: (r, ml) => { const m = ml.filter((v): v is number => v !== null); return { v: median(m), conf: m.length >= 4 && t20(r) >= 1 }; } },
  { label: '最尤・4件以上（20dB を問わない）', pick: (_r, ml) => { const m = ml.filter((v): v is number => v !== null); return { v: median(m), conf: m.length >= 4 }; } },
  { label: '最尤・3件以上（20dB を問わない）', pick: (_r, ml) => { const m = ml.filter((v): v is number => v !== null); return { v: median(m), conf: m.length >= 3 }; } },
];

function run(speakers: readonly string[]): void {
  console.log(`話者: ${speakers.join(' / ')}`);
  console.log('\nA. 減衰イベントごとの誤差（全 120 秒。平均誤差 / 偏り、単位は秒）');
  console.log('| 真の RT60 | DRR | 落差 | 件数 | 直線 | 最尤 |');
  const bTables: string[] = [];
  for (const rt of RT60S) for (const drr of DRRS) {
    const buckets = [[10, 14], [14, 20], [20, 99]] as const;
    const errs = buckets.map(() => ({ lin: [] as number[], ml: [] as number[] }));
    const per = RULES.map(() => ({ n: 0, conf: 0, err: [] as number[] }));
    speakers.forEach((spk, i) => {
      const x = signal(spk, i, rt, drr);
      const r = estimateReverb(x, SR);
      r.perEventSpan.forEach(([a, b], k) => {
        const m = mlDecayRt60(x, a, b, SR);
        const bi = buckets.findIndex(([lo, hi]) => r.perEventDropDb[k] >= lo && r.perEventDropDb[k] < hi);
        if (bi < 0 || m === null) return;
        errs[bi].lin.push(r.perEventRt60[k] - rt);
        errs[bi].ml.push(m - rt);
      });
      const win = ROOM_WINDOW_SEC * SR;
      for (let end = win; end <= x.length; end += 5 * SR) {
        const w = x.subarray(end - win, end);
        const rw = estimateReverb(w, SR);
        const ml = rw.perEventSpan.map(([a, b]) => mlDecayRt60(w, a, b, SR));
        RULES.forEach((rule, j) => {
          const { v, conf } = rule.pick(rw, ml);
          per[j].n++;
          if (v !== null && conf) { per[j].conf++; per[j].err.push(v - rt); }
        });
      }
    });
    buckets.forEach(([lo, hi], bi) => {
      const e = errs[bi];
      console.log(`| ${rt} 秒 | ${drr} dB | ${lo}〜${hi === 99 ? '' : hi}dB | ${e.lin.length} | ${f(mae(e.lin))} / ${f(bias(e.lin))} | ${f(mae(e.ml))} / ${f(bias(e.ml))} |`);
    });
    for (let j = 0; j < RULES.length; j++) {
      const p = per[j];
      const worst = p.err.length ? Math.max(...p.err.map(Math.abs)) : null;
      bTables.push(`| ${rt} 秒 | ${drr} dB | ${RULES[j].label} | ${pct(p.conf / p.n)} | ${f(mae(p.err))} / ${f(bias(p.err))} | ${f(worst)} |`);
    }
  }
  console.log('\nB. 60 秒の窓（5 秒ずつずらす）での確定値');
  console.log('| 真の RT60 | DRR | 規則 | 確定値の割合 | 確定値の平均誤差 / 偏り | 最悪 |');
  for (const l of bTables) console.log(l);
}

const args = parseArgs(process.argv.slice(2));
requireVctk();
run(args.holdout === true ? HOLDOUT_SPEAKERS : TUNE_SPEAKERS);
