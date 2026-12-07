<script lang="ts">
  /**
   * ダイナミクスチェック。会場で鳴っている声の大きさの分布を出し、コンプレッサーを
   * 掛けるか・どこから掛けるかを決める材料にする。
   *
   * 区間は「区切る」で分ける。話者ごとに区切れば話者間の差、コンプを入れる前と後で
   * 区切れば前後の比較になる。どちらの区切りかは画面からは分からないので、文言は
   * 両方の読み方ができる形にしてある。
   *
   * 出すのは差と幅だけ。LUFS の値そのものはマイクの感度で変わるので出さない。
   */
  import { onDestroy, onMount } from 'svelte';
  import type { Lang } from '../../shell/i18n.ts';
  import { DEFAULT_STALL_MS, MonitorSession } from '../../lib/audio/session.svelte.ts';
  import { formatSigned } from '../../lib/format.ts';
  import { BLOCK_SEC } from '../../lib/dsp/loudness.ts';
  import { SpeakerChangeDetector } from '../../lib/speech/speaker-change.ts';
  import { monitorErrorMsg } from '../common-text.ts';
  import { T } from './i18n.ts';
  import {
    DynamicsMeter, HIST_HI, HIST_LO, LRA_DIFF_LU, MIN_SECTION_SEC, SECTION_DIFF_LU,
    SWELL_DIFF_LU, THRESHOLD_SHARES,
    type DynamicsState, type SectionStats,
  } from './dynamics.ts';

  let { lang }: { lang: Lang } = $props();
  const t = $derived(T[lang]);

  /**
   * 解析器。**中断では作り直さない**——区間は持ち越すのが約束で、区間は解析器が持っている。
   * サンプルレートが変わったとき（別のマイク）と、自分で止めたときだけ捨てる。
   */
  let meter: DynamicsMeter | null = null;
  let readout = $state<DynamicsState | null>(null);
  /** 画面の更新は 0.5 秒ごと。毎ブロック（0.1 秒）並べ替えると端末が重い */
  let lastPaint = 0;

  /**
   * 話者の交代の検出（#28 の候補4、`validation/speaker-change.md`）。**知らせるだけで、
   * 自動では区切らない**。区切るたびに作り直し、いまの区間の中だけを比べる。
   * 交代に気づくのは十数秒後なので、区切るときは替わったところ（ブロックの番号）まで戻る。
   */
  let speaker: SpeakerChangeDetector | null = null;
  /** 検出器を作った時点の、解析器のブロック数（検出器の時刻をブロックの番号に直す） */
  let speakerBase = 0;
  let speakerSeen = 0;
  /** 替わったと見られるブロックの番号。null なら知らせていない */
  let speakerHint = $state<number | null>(null);

  function newSpeaker(sampleRate: number): void {
    speaker = new SpeakerChangeDetector(sampleRate);
    speakerBase = meter?.blockCount ?? 0;
    speakerSeen = 0;
    speakerHint = null;
  }

  const session = new MonitorSession({
    onStart: ({ sampleRate }) => {
      if (meter && meter.sampleRate === sampleRate) meter.resume();
      else { meter = new DynamicsMeter(sampleRate); speaker = null; }
      if (!speaker) newSpeaker(sampleRate);
      readout = meter.state;
    },
    onChunk: (chunk) => {
      if (speaker) {
        speaker.push(chunk);
        if (speaker.changes.length > speakerSeen) {
          speakerSeen = speaker.changes.length;
          speakerHint = speakerBase + Math.round(speaker.changeStarts[speakerSeen - 1] / BLOCK_SEC);
        }
      }
      if (!meter?.push(chunk)) return;
      // 集計（並べ替え）は state を読むたびに走るので、間引く判定には blockCount を使う。
      // 以前は判定のために毎チャンク state を読み、間引きが効いていなかった（コードレビューで発覚）
      if (meter.blockCount - lastPaint >= 5 || readout === null) {
        lastPaint = meter.blockCount;
        readout = meter.state;
      }
    },
    onStop: (reason) => {
      readout = null;
      if (reason === 'user') { meter = null; lastPaint = 0; speaker = null; speakerHint = null; }
    },
    stallMs: DEFAULT_STALL_MS,
    wakeLock: true,
  });

  const monitorState = $derived(session.state);
  const errorMsg = $derived(monitorErrorMsg(session.errorKind, session.errorDetail, t));

  const start = (): void => { void session.start(); };
  const stop  = (): void => session.stop();
  onMount(start);
  onDestroy(() => session.dispose());

  function split(): void {
    if (!meter) return;
    meter.split();
    newSpeaker(meter.sampleRate);
    readout = meter.state;
  }
  function reset(): void {
    if (!meter) return;
    meter.reset();
    newSpeaker(meter.sampleRate);
    readout = meter.state;
  }
  /** 知らせた交代のところまで戻って区切る */
  function splitAtChange(): void {
    if (!meter || speakerHint === null) return;
    meter.splitAt(speakerHint);
    newSpeaker(meter.sampleRate);
    readout = meter.state;
  }
  const dismissSpeaker = (): void => { speakerHint = null; };

  const r1 = (v: number): string => (Math.round(v * 2) / 2).toFixed(1);
  const sig = (v: number): string => formatSigned(Math.round(v * 2) / 2);

  const current = $derived(readout ? readout.sections[readout.sections.length - 1] : null);
  const ready = $derived(readout ? readout.sections.filter((s) => s.ready && s.medianLufs !== null) : []);
  const base = $derived(readout?.sections.find((s) => s.ready && s.medianLufs !== null) ?? null);

  /** 区間の間の大きさの差（数値が出ている区間だけ） */
  const levelSpread = $derived.by(() => {
    if (ready.length < 2) return null;
    const hi = ready.reduce((a, b) => (b.medianLufs! > a.medianLufs! ? b : a));
    const lo = ready.reduce((a, b) => (b.medianLufs! < a.medianLufs! ? b : a));
    return { db: hi.medianLufs! - lo.medianLufs!, hi: hi.n, lo: lo.n };
  });

  /** 直前の区間との山の高さの比較（どちらも数値が出ているとき） */
  const swellCompare = $derived.by(() => {
    if (ready.length < 2) return null;
    const b = ready[ready.length - 1];
    const a = ready[ready.length - 2];
    if (a.swell === null || b.swell === null) return null;
    return { n: b.n, prev: a.n, d: b.swell - a.swell };
  });

  /** 区間の音量の、ふだん(0)からの差を棒の高さに */
  function histBars(s: SectionStats): { lu: number; h: number }[] {
    if (!s.histogram) return [];
    const max = Math.max(...s.histogram, 1);
    return s.histogram.map((c, i) => ({ lu: HIST_LO + i, h: c / max }));
  }

  /** ヒストグラム上の位置（0..1） */
  const histX = (lu: number): number => Math.max(0, Math.min(1, (lu - HIST_LO) / (HIST_HI - HIST_LO)));

  /**
   * 声を拾っているか。**絶対値で切らない**——以前は -60 LUFS で切っており、感度の低いマイクでは
   * 話していても「声を待っています」と出た（コードレビューで発覚）。LRA と同じゲート
   * （絶対 −70 LUFS、いまの区間の中央値から −20 LU）を通っていれば声とみなす。
   */
  const speaking = $derived.by(() => {
    const st = readout?.shortTerm ?? null;
    if (st === null || st <= -70) return false;
    const med = current?.medianLufs ?? null;
    return med === null || st > med - 20;
  });

  /** 生のレベルバー（相対の動きだけ。目盛りは無い） */
  const barRatio = (lufs: number | null): number =>
    lufs === null ? 0 : Math.max(0, Math.min(1, (lufs + 70) / 70));
</script>

{#if monitorState === 'stalled'}
  <div class="narrow-wrap">
    <div class="panel" role="alert">
      <p class="panel-label stalled-label">{t.stalledTitle}</p>
      <p class="note">{t.stalledBody}</p>
      <button class="btn-primary" onclick={start}>{t.resumeBtn}</button>
    </div>
    <div class="actions">
      <button class="btn-quiet" onclick={stop}>{t.stopBtn}</button>
    </div>
  </div>
{:else if monitorState !== 'listening' || readout === null || current === null}
  <div class="narrow-wrap">
    <div class="panel">
      <p class="note">{t.note}</p>
      {#if monitorState === 'error'}
        <p class="error" role="alert">{errorMsg}</p>
      {/if}
      <button class="btn-primary" onclick={start} disabled={monitorState === 'starting'}>
        {monitorState === 'error' ? t.retryBtn : t.startBtn}
      </button>
    </div>
  </div>
{:else}
  <div class="narrow-wrap">
    <div class="panel readout">
      <p class="panel-label">{t.monitoring}</p>
      <div class="live" aria-hidden="true"><div class="live-fill" style:width="{barRatio(readout.shortTerm) * 100}%"></div></div>

      <section class="current">
        <p class="section-title">{t.currentSection(current.n)}</p>
        <p class="voice" class:on={speaking}>
          {speaking ? t.speaking : t.waitingVoice}
        </p>
        <!-- 主要な操作は区間の見出しのすぐ下に置く（#29）。以前は各数値の説明の下で、
             375×667 で「区切る」が 1049px、停止が 1297px だった -->
        <div class="primary-actions">
          <button class="btn-primary" onclick={split}>{t.splitBtn}</button>
          <button class="btn-quiet stop" onclick={stop}>{t.stopBtn}</button>
        </div>
        {#if speakerHint !== null}
          <!-- 交代は知らせるだけ。区切るかは人が決める（空振りは見落としより重い） -->
          <div class="speaker-hint" role="status">
            <p class="speaker-title">{t.speakerHint}</p>
            <p class="passive">{t.speakerHintNote}</p>
            <div class="primary-actions">
              <button class="btn-primary" onclick={splitAtChange}>{t.speakerSplitBtn}</button>
              <button class="btn-quiet stop" onclick={dismissSpeaker}>{t.speakerDismissBtn}</button>
            </div>
          </div>
        {/if}
        {#if !current.ready}
          <p class="need" role="status">{t.needMore(MIN_SECTION_SEC - current.speechSec)}</p>
        {:else}
          <dl class="stats">
            <div class="stat">
              <dt>{t.lraLabel}</dt>
              <dd class="stat-val">{r1(current.lra ?? 0)} LU</dd>
            </div>
            <div class="stat">
              <dt>{t.swellLabel}</dt>
              <dd class="stat-val">{r1(current.swell ?? 0)} LU</dd>
            </div>
            <div class="stat">
              <dt>{t.peakLabel}</dt>
              <dd class="stat-val">{t.peakValue(r1(current.peakAbove ?? 0))}</dd>
            </div>
            {#if current.thresholdAbove}
              <div class="stat">
                <dt>{t.thresholdLabel}</dt>
                {#each THRESHOLD_SHARES as share, i (share)}
                  <dd class="stat-line">{t.thresholdLine(Math.round(share * 100), r1(current.thresholdAbove[i]))}</dd>
                {/each}
              </div>
            {/if}
          </dl>
        {/if}
      </section>

      {#if readout.sections.length > 1}
        <section class="sections">
          <p class="section-label">{t.sectionsLabel}</p>
          <table class="sec-table">
            <thead>
              <tr><th></th><th>{t.colLevel}</th><th>{t.colLra}</th><th>{t.colSwell}</th></tr>
            </thead>
            <tbody>
              {#each readout.sections as s (s.n)}
                <tr class="sec-row">
                  <th scope="row">{t.sectionName(s.n)}</th>
                  {#if s.ready && s.medianLufs !== null && base !== null}
                    <td>{s.n === base.n ? '0.0' : sig(s.medianLufs - base.medianLufs!)} LU</td>
                    <td>{r1(s.lra ?? 0)}</td>
                    <td>{r1(s.swell ?? 0)}</td>
                  {:else}
                    <td colspan="3" class="muted">{t.notReady}</td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>

          {#if levelSpread}
            <p class="finding">
              {levelSpread.db >= SECTION_DIFF_LU
                ? t.levelSpread(r1(levelSpread.db), levelSpread.hi, levelSpread.lo)
                : t.levelWithin(SECTION_DIFF_LU.toFixed(0))}
            </p>
          {/if}
          {#if swellCompare}
            <p class="finding">
              {swellCompare.d <= -SWELL_DIFF_LU
                ? t.swellLower(swellCompare.n, swellCompare.prev, r1(-swellCompare.d))
                : swellCompare.d >= SWELL_DIFF_LU
                  ? t.swellHigher(swellCompare.n, swellCompare.prev, r1(swellCompare.d))
                  : t.swellSame(swellCompare.n, swellCompare.prev, r1(Math.abs(swellCompare.d)), SWELL_DIFF_LU.toFixed(1))}
            </p>
          {/if}
          <button class="btn-quiet small" onclick={reset}>{t.resetBtn}</button>
        </section>
      {/if}

      {#if current.ready && current.histogram}
            <p class="section-label">{t.histLabel}</p>
            <div class="hist" aria-hidden="true">
              {#each histBars(current) as b (b.lu)}
                <div class="hist-bar" class:zero={b.lu === 0} style:height="{b.h * 100}%"></div>
              {/each}
              {#if current.thresholdAbove}
                {#each current.thresholdAbove as th, i (i)}
                  <div class="hist-mark" style:left="{histX(th) * 100}%"></div>
                {/each}
              {/if}
            </div>
            <div class="hist-axis" aria-hidden="true">
              <span>{HIST_LO}</span><span>0</span><span>+{HIST_HI}</span>
            </div>
      {/if}

      <!-- 注記はここに畳む。消さずに移す（#29） -->
      <details class="about">
        <summary>{t.aboutLabel}</summary>
        <p class="passive">{t.splitHint}</p>
        <p class="passive">{t.speakerAbout}</p>
        <p class="passive"><strong>{t.lraLabel}</strong>: {t.lraHint}</p>
        <p class="passive"><strong>{t.swellLabel}</strong>: {t.swellHint}</p>
        <p class="passive"><strong>{t.peakLabel}</strong>: {t.peakHint}</p>
        <p class="passive"><strong>{t.thresholdLabel}</strong>: {t.thresholdHint}</p>
        <p class="passive">{t.lraNote(LRA_DIFF_LU.toFixed(0))}</p>
        <p class="passive">{t.roomNote}</p>
        <p class="passive">{t.passiveNote}</p>
        <p class="device">{t.deviceLabel}: {session.deviceLabel || t.deviceUnknown}</p>
      </details>
    </div>
  </div>
{/if}

<style>
  .live {
    margin-top: 0.6rem;
    height: 6px;
    background: var(--track);
    border-radius: 3px;
    overflow: hidden;
  }
  .live-fill { height: 100%; background: var(--accent); transition: width 0.1s linear; }

  .current, .sections { margin-top: 1rem; text-align: left; }
  .section-title { font-size: 0.9rem; font-weight: 800; color: var(--ink); }
  .need {
    margin-top: 0.4rem;
    font-size: 0.95rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }

  .stats { margin-top: 0.6rem; display: grid; grid-template-columns: 1fr 1fr; column-gap: 0.8rem; }
  .stats .stat:last-child:nth-child(odd), .stats .stat:has(.stat-line) { grid-column: 1 / -1; }
  .stat { padding: 0.5rem 0; border-bottom: 1px solid var(--line); }
  .stat dt { font-size: 0.72rem; font-weight: 700; color: var(--muted); }
  .stat-val {
    margin-top: 0.1rem;
    font-size: 1.05rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }
  .stat-line { margin-top: 0.15rem; font-size: 0.85rem; font-weight: 700; color: var(--ink); }

  .section-label {
    margin-top: 1.1rem;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--muted);
  }

  .hist {
    position: relative;
    margin-top: 0.4rem;
    height: 64px;
    display: flex;
    align-items: flex-end;
    gap: 1px;
    background: var(--track);
    border-radius: 2px;
  }
  .hist-bar { flex: 1; background: var(--muted); opacity: 0.7; }
  .hist-bar.zero { background: var(--ink); opacity: 1; }
  .hist-mark {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: var(--accent);
  }
  .hist-axis {
    display: flex;
    justify-content: space-between;
    font-size: 0.6rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .voice { margin-top: 0.6rem; font-size: 0.75rem; color: var(--muted); }
  .voice.on { color: var(--accent); font-weight: 700; }

  .sec-table {
    margin-top: 0.4rem;
    width: 100%;
    border-collapse: collapse;
    font-size: 0.8rem;
    font-variant-numeric: tabular-nums;
  }
  .sec-table th, .sec-table td {
    padding: 0.35rem 0.2rem;
    border-bottom: 1px solid var(--line);
    text-align: right;
    color: var(--ink);
  }
  .sec-table thead th { font-size: 0.62rem; font-weight: 700; color: var(--muted); }
  .sec-table tbody th { text-align: left; font-weight: 700; }
  .sec-table td.muted { text-align: left; color: var(--muted); }

  .finding { margin-top: 0.6rem; font-size: 0.85rem; font-weight: 700; color: var(--ink); line-height: 1.5; }
  .btn-quiet.small { margin-top: 0.6rem; }

  .passive {
    margin-top: 0.35rem;
    font-size: 0.68rem;
    line-height: 1.5;
    color: var(--muted);
    text-align: left;
  }

  .actions { margin-top: 1.1rem; }
  .speaker-hint {
    margin-top: 0.8rem; padding: 0.7rem 0.8rem;
    border: 1px solid var(--accent, var(--line)); border-radius: 10px; text-align: left;
  }
  .speaker-title { margin: 0; font-weight: 700; }
  .speaker-hint .passive { margin-top: 0.3rem; }
</style>
