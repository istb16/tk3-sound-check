<script lang="ts">
  /**
   * バランスチェック。ステージ近くで基準を取り、客席で測って、オクターブごとの
   * 声のバランスの違いを出す。
   *
   * 取り込みは「押してから声30秒」の2回で、録りっぱなしの平均にはしない。歩いて
   * 席を移る間の音が混ざると、どちらの場所の測定でもなくなるからである。
   *
   * 出すのは**形の差**だけ。客席は遠いぶん全体が小さいが、それはボリュームの話で、
   * ここで知りたいのは高音・低音の偏りである。
   */
  import { onDestroy, onMount } from 'svelte';
  import type { Lang } from '../../shell/i18n.ts';
  import { DEFAULT_STALL_MS, MonitorSession } from '../../lib/audio/session.svelte.ts';
  import { formatOctaveBand } from '../../lib/dsp/octave.ts';
  import { formatSigned } from '../../lib/format.ts';
  import { monitorErrorMsg } from '../common-text.ts';
  import { T } from './i18n.ts';
  import {
    BalanceMeter, CALL_DB, CALLABLE_BANDS_HZ, STANDARD_CALL_DB,
    type BalanceState,
  } from './balance.ts';

  let { lang }: { lang: Lang } = $props();
  const t = $derived(T[lang]);

  /** 棒の目盛りの端[dB]。これを超える差は端で止める（数字は出す） */
  const BAR_RANGE_DB = 12;

  let meter: BalanceMeter | null = null;
  let readout = $state<BalanceState | null>(null);

  /**
   * 取った基準と客席。**解析器ではなくここが持つ**——中断すると解析器は作り直されるが、
   * 取ったものは持ち越す。
   */
  let saved = { referenceDb: null as number[] | null, seatDb: null as number[] | null };

  const session = new MonitorSession({
    onStart: ({ sampleRate }) => {
      meter = new BalanceMeter(sampleRate);
      meter.adopt(saved);
      readout = meter.state;
    },
    onChunk: (chunk) => {
      if (!meter?.push(chunk)) return;
      readout = meter.state;
      saved = { referenceDb: readout.referenceDb, seatDb: readout.seatDb };
    },
    onStop: (reason) => {
      meter = null;
      readout = null;
      // 自分で止めたときだけ取ったものを捨てる。中断（画面が消えた）では持ち越す
      if (reason === 'user') saved = { referenceDb: null, seatDb: null };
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

  function takeReference(): void { meter?.beginReference(); if (meter) readout = meter.state; }
  function takeSeat(): void { meter?.beginSeat(); if (meter) readout = meter.state; }
  function cancel(): void { meter?.cancel(); if (meter) readout = meter.state; }

  const band = (hz: number): string => formatOctaveBand(hz);
  const fmt = (db: number): string => formatSigned(Math.round(db * 2) / 2);
  const callable = (hz: number): boolean => CALLABLE_BANDS_HZ.includes(hz);

  interface Finding { hz: number; db: number; }

  /** 判定に使うバンドのうち、下限を超えたもの */
  function findings(diff: number[] | null, bands: number[], limit: number): Finding[] {
    if (!diff) return [];
    return bands
      .map((hz, i) => ({ hz, db: diff[i] }))
      .filter((f) => callable(f.hz) && Math.abs(f.db) >= limit);
  }

  const seatFindings = $derived(readout ? findings(readout.seatVsReference, readout.bands, CALL_DB) : []);
  const standardFindings = $derived(readout ? findings(readout.vsStandard, readout.bands, STANDARD_CALL_DB) : []);

  /** 棒の高さ（中央からの割合、±1） */
  const barRatio = (db: number): number => Math.max(-1, Math.min(1, db / BAR_RANGE_DB));
</script>

{#snippet bars(diff: number[], bands: number[], limit: number)}
  <div class="bars" aria-hidden="true">
    {#each bands as hz, i (hz)}
      {@const d = diff[i]}
      <div class="bar-col" class:muted={!callable(hz)} class:hot={callable(hz) && Math.abs(d) >= limit}>
        <span class="bar-val">{fmt(d)}</span>
        <div class="bar-track">
          <div class="bar-zero"></div>
          <div
            class="bar-fill"
            style:height="{Math.abs(barRatio(d)) * 50}%"
            style:bottom={d >= 0 ? '50%' : `${50 - Math.abs(barRatio(d)) * 50}%`}
          ></div>
        </div>
        <span class="bar-name">{band(hz)}</span>
      </div>
    {/each}
  </div>
{/snippet}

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
{:else if monitorState !== 'listening' || readout === null}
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

      {#if readout.capturing !== null}
        <!-- 取り込み中。残りは声の秒数で、誰も喋っていない間は減らない -->
        <div class="capture" role="status">
          <p class="capture-title">{readout.capturing === 'reference' ? t.step1 : t.step2}</p>
          <p class="big-sec">{t.capturing(readout.remainingSec)}</p>
          <p class="voice" class:on={readout.speaking}>{readout.speaking ? t.speaking : t.waitingVoice}</p>
          <div class="primary-actions">
            <button class="btn-quiet" onclick={cancel}>{t.cancelBtn}</button>
            <button class="btn-quiet stop" onclick={stop}>{t.stopBtn}</button>
          </div>
        </div>
      {:else}
        <!-- 手順の説明は「この数字について」に畳み、ボタンを上に寄せる（#29）。
             以前は説明文が各手順の下にあり、停止が 375×667 で 774px、結果の棒が2画面目だった -->
        <section class="step">
          <p class="step-title">{t.step1}{#if readout.referenceDb}<span class="done">{t.referenceDone}</span>{/if}</p>
          <button class={readout.referenceDb ? 'btn-quiet' : 'btn-primary'} onclick={takeReference}>
            {readout.referenceDb ? t.referenceAgainBtn : t.referenceBtn}
          </button>
        </section>
        <section class="step">
          <p class="step-title">{t.step2}</p>
          <div class="primary-actions">
            <button class={readout.referenceDb ? 'btn-primary' : 'btn-quiet'} onclick={takeSeat}>
              {readout.seatDb ? t.seatAgainBtn : t.seatBtn}
            </button>
            <button class="btn-quiet stop" onclick={stop}>{t.stopBtn}</button>
          </div>
        </section>
      {/if}

      <!-- 主: 客席とステージ近くの差 -->
      <p class="section-label">{t.diffLabel}</p>
      {#if readout.seatVsReference}
        {@render bars(readout.seatVsReference, readout.bands, CALL_DB)}
        {#if seatFindings.length > 0}
          <ul class="findings">
            {#each seatFindings as f (f.hz)}
              {@const r = t.region[band(f.hz)]}
              <li>
                <span class="f-main">{f.db > 0 ? t.stronger(band(f.hz), r, fmt(f.db)) : t.weaker(band(f.hz), r, fmt(f.db))}</span>
                <span class="f-hint">{f.db > 0 ? t.cutHint(band(f.hz)) : t.boostHint(band(f.hz))}</span>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="hint left ok">{t.withinRange(CALL_DB.toFixed(1))}</p>
        {/if}
      {:else}
        <p class="hint left">{t.diffNoReference}</p>
      {/if}

      <!-- 参考: 標準的な話し声の形との差 -->
      {#if readout.vsStandard}
        <p class="section-label">{t.standardLabel}</p>
        {@render bars(readout.vsStandard, readout.bands, STANDARD_CALL_DB)}
        {#if standardFindings.length > 0}
          <ul class="findings">
            {#each standardFindings as f (f.hz)}
              {@const r = t.region[band(f.hz)]}
              <li><span class="f-main">{f.db > 0 ? t.standardStronger(band(f.hz), r, fmt(f.db)) : t.standardWeaker(band(f.hz), r, fmt(f.db))}</span></li>
            {/each}
          </ul>
        {:else}
          <p class="hint left">{t.standardWithin(STANDARD_CALL_DB.toFixed(0))}</p>
        {/if}
      {/if}

      <!-- 注記はここに畳む。消さずに移す（#29） -->
      <details class="about">
        <summary>{t.aboutLabel}</summary>
        <p class="passive">{t.step1Hint}</p>
        <p class="passive">{t.step2Hint}</p>
        <p class="passive">{t.sameTalkerNote}</p>
        <p class="passive">{t.notCalledNote}</p>
        {#if readout.vsStandard}<p class="passive">{t.standardNote}</p>{/if}
        <p class="passive">{t.passiveNote}</p>
        <p class="device">{t.deviceLabel}: {session.deviceLabel || t.deviceUnknown}</p>
      </details>
    </div>
  </div>
{/if}

<style>
  .hint.left { text-align: left; }
  .hint.ok { color: var(--ink); font-weight: 700; }

  .step { margin-top: 0.9rem; text-align: left; }
  .step-title { font-size: 0.9rem; font-weight: 800; color: var(--ink); }
  .step button { margin-top: 0.5rem; }
  .step .primary-actions { margin-top: 0.5rem; }
  .step .primary-actions button { margin-top: 0; }
  .done { margin-left: 0.5rem; font-size: 0.72rem; font-weight: 700; color: var(--muted); }

  .capture { margin-top: 0.8rem; text-align: left; }
  .capture-title { font-size: 0.9rem; font-weight: 800; color: var(--ink); }
  .big-sec {
    margin-top: 0.3rem;
    font-size: 1.1rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }
  .voice { margin-top: 0.2rem; font-size: 0.75rem; color: var(--muted); }
  .voice.on { color: var(--accent); font-weight: 700; }

  .section-label {
    margin-top: 1.3rem;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--muted);
    text-align: left;
  }

  .bars {
    margin-top: 0.5rem;
    display: flex;
    gap: 0.35rem;
  }

  .bar-col { flex: 1; text-align: center; }

  .bar-val {
    display: block;
    font-size: 0.62rem;
    font-weight: 700;
    color: var(--body);
    font-variant-numeric: tabular-nums;
  }

  .bar-track {
    position: relative;
    height: 96px;
    margin-top: 0.2rem;
    background: var(--track);
    border-radius: 2px;
    overflow: hidden;
  }

  .bar-zero {
    position: absolute;
    left: 0;
    top: 50%;
    width: 100%;
    height: 1px;
    background: var(--muted);
    opacity: 0.6;
  }

  .bar-fill {
    position: absolute;
    left: 15%;
    width: 70%;
    background: var(--muted);
    border-radius: 1px;
  }

  .hot .bar-fill { background: var(--accent); }
  .hot .bar-val { color: var(--ink); }
  .muted { opacity: 0.45; }

  .bar-name {
    display: block;
    margin-top: 0.25rem;
    font-size: 0.6rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }

  .findings {
    margin-top: 0.6rem;
    list-style: none;
    text-align: left;
  }

  .findings li {
    padding: 0.45rem 0;
    border-bottom: 1px solid var(--line);
  }

  .findings li:last-child { border-bottom: none; }
  .f-main { display: block; font-size: 0.85rem; font-weight: 800; color: var(--ink); }
  .f-hint { display: block; margin-top: 0.15rem; font-size: 0.74rem; color: var(--body); }

  .passive {
    margin-top: 0.35rem;
    font-size: 0.68rem;
    line-height: 1.5;
    color: var(--muted);
    text-align: left;
  }

  .actions { margin-top: 1.1rem; }
</style>
