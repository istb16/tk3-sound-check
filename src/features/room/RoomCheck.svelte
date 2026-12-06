<script lang="ts">
  /**
   * ルームチェック。会場で鳴っている声を客席で聞き続け、部屋の残響時間と
   * 声と暗騒音の比（SNR）を出す。
   *
   * 音質チェックから部屋の要因（残響・騒音）を分けて会場側へ移したもの（#16）。
   * 音質チェックは「このマイクで録れているか」、こちらは「この部屋で、この鳴らし方で
   * 客席に届いているか」を答える。SNR は両方に出す——同じ数字に、マイクとの距離と
   * 部屋の騒音の両方が入っているからで、直し方がそれぞれ違う。
   *
   * 点数は出さない。残響は「目安に対してどうか」、SNR は「境界に対してどうか」だけを
   * 言い、直し方を添える。残響の目安は部屋の容積で変わるが容積は測れないので、
   * 広さを選んでもらう。
   */
  import { onDestroy, onMount } from 'svelte';
  import type { Lang } from '../../shell/i18n.ts';
  import { DEFAULT_STALL_MS, MonitorSession } from '../../lib/audio/session.svelte.ts';
  import { monitorErrorMsg } from '../common-text.ts';
  import { formatOctaveBand } from '../../lib/dsp/octave.ts';
  import { BAND_SNR_CALL_DB, BAND_SNR_MAX_DB, BAND_SNR_MIN_DB } from './band-snr.ts';
  import { T } from './i18n.ts';
  import {
    EMPTY_ROOM_STATE, ROOM_VOLUME_M3, RoomMeter,
    rateReverb, rateSnr, targetRt60Sec,
    type RoomSize, type RoomState,
  } from './room.ts';

  let { lang }: { lang: Lang } = $props();
  const t = $derived(T[lang]);

  const SIZE_KEY = 'room-size';
  const SIZES: RoomSize[] = ['small', 'medium', 'large'];

  /**
   * 会場の広さ。**覚えておく。** 同じ会場で何度も開くのが普通で、そのたびに
   * 選び直させる理由が無い。保存できない環境（プライベートブラウズ等）でも動く。
   */
  function loadSize(): RoomSize {
    try {
      const v = localStorage.getItem(SIZE_KEY);
      if (v === 'small' || v === 'medium' || v === 'large') return v;
    } catch { /* 保存できない環境 */ }
    // 主に想定する現場はホール・講演会なので、その中間を既定にする
    return 'medium';
  }

  let size = $state<RoomSize>(loadSize());
  let readout = $state<RoomState>(EMPTY_ROOM_STATE);
  let meter: RoomMeter | null = null;

  function chooseSize(next: RoomSize): void {
    size = next;
    try { localStorage.setItem(SIZE_KEY, next); } catch { /* 保存できない環境 */ }
  }

  const session = new MonitorSession({
    onStart: ({ sampleRate }) => {
      meter = new RoomMeter(sampleRate);
      readout = EMPTY_ROOM_STATE;
    },
    onChunk: (chunk) => {
      if (meter?.push(chunk)) readout = meter.state;
    },
    onStop: () => {
      // 止まった値を残さない。止まった後の「1.2 秒」は、いま測っている値と見分けがつかない
      meter = null;
      readout = EMPTY_ROOM_STATE;
    },
    stallMs: DEFAULT_STALL_MS,
    wakeLock: true,
  });

  const monitorState = $derived(session.state);
  const errorMsg = $derived(monitorErrorMsg(session.errorKind, session.errorDetail, t));

  const start = (): void => { void session.start(); };
  const stop  = (): void => session.stop();

  // 画面を開いたらそのまま聞き始める。開始前に選ぶものが無い（広さは測りながら選べる）
  onMount(start);
  onDestroy(() => session.dispose());

  /** 窓が埋まるまでは、値が出ていても参考値として扱う */
  const filling = $derived(readout.windowRemainingSec > 0);

  const target = $derived(targetRt60Sec(ROOM_VOLUME_M3[size]));
  const reverbRating = $derived(readout.rt60Sec === null ? null : rateReverb(readout.rt60Sec, size));
  /** 確定値でなければ評価の色を付けない（参考値を断定する見た目にしない） */
  const reverbTentative = $derived(readout.rt60Sec !== null && (!readout.rt60Confident || filling));
  const snrRating = $derived(readout.snrDb === null ? null : rateSnr(readout.snrDb));
  const snrTentative = $derived(readout.snrDb !== null && filling);

  /** 直し方。確定した評価にだけ出す（参考値で直し方を指示しない） */
  const showReverbAdvice = $derived(!reverbTentative && (reverbRating === 'long' || reverbRating === 'too-long'));
  const showNoiseAdvice = $derived(!snrTentative && (snrRating === 'usable' || snrRating === 'poor'));
  /** 帯域ごとの SNR。値が1つでも出ていれば欄を出す */
  const bandRows = $derived(readout.bands.map((hz, i) => ({ hz, db: readout.bandSnrDb[i] ?? null })));
  const hasBands = $derived(bandRows.some((r) => r.db !== null));
  /** 境界未満の帯域。窓が埋まるまでは言わない（参考値で騒音源を探させない） */
  const lowBands = $derived(filling ? [] : bandRows.filter((r) => r.db !== null && r.db < BAND_SNR_CALL_DB));
  const bandRatio = (db: number): number =>
    Math.max(0, Math.min(1, (db - BAND_SNR_MIN_DB) / (BAND_SNR_MAX_DB - BAND_SNR_MIN_DB)));
  const fmtBand = (db: number): string => (db >= BAND_SNR_MAX_DB ? `${BAND_SNR_MAX_DB}+` : `${Math.round(db)}`);

  const settled = $derived(!filling && readout.rt60Sec !== null && readout.rt60Confident && readout.snrDb !== null);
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
{:else if monitorState !== 'listening'}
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
      {#if filling}
        <p class="hint left">{t.filling(readout.windowRemainingSec)}</p>
      {/if}

      <!-- 主役の2つの数字は横に並べる。スマホで最初の画面に入れるため（#29）。
           以前は縦に並べ、それぞれの下に説明を毎回出していたので、停止が 375×667 で 1298px にあった -->
      <div class="metric-row">
        <section class="metric" aria-labelledby="room-reverb">
          <p class="section-label" id="room-reverb">{t.reverbLabel}</p>
          {#if readout.rt60Sec === null}
            <p class="not-yet">{t.notYet}</p>
          {:else}
            <p class="big" class:tentative={reverbTentative}>
              {t.seconds(readout.rt60Sec)}<span class="unit">{lang === 'ja' ? '秒' : 's'}</span>
            </p>
            {#if reverbTentative}
              <p class="not-yet">{t.tentativeShort}</p>
            {:else if reverbRating}
              <p class="rating" data-rating={reverbRating}>{t.reverbRating[reverbRating]}</p>
            {/if}
          {/if}
        </section>

        <section class="metric" aria-labelledby="room-snr">
          <p class="section-label" id="room-snr">{t.snrLabel}</p>
          {#if readout.snrDb === null}
            <p class="not-yet">{t.notYet}</p>
          {:else}
            <p class="big" class:tentative={snrTentative}>
              {Math.round(readout.snrDb)}<span class="unit">dB</span>
            </p>
            {#if !snrTentative && snrRating}
              <p class="rating" data-rating={snrRating}>{t.snrRating[snrRating]}</p>
            {/if}
          {/if}
        </section>
      </div>

      <p class="target">{t.reverbTarget(target.toFixed(1), t.sizes[size])}</p>
      <div class="sizes" role="radiogroup" aria-label={t.sizeLabel}>
        {#each SIZES as s (s)}
          <button
            class="size"
            role="radio"
            aria-checked={size === s}
            class:active={size === s}
            onclick={() => chooseSize(s)}
          >{t.sizes[s]}</button>
        {/each}
      </div>

      <div class="primary-actions">
        <button class="btn-quiet stop" onclick={stop}>{t.stopBtn}</button>
      </div>

      {#if hasBands}
        <!-- 帯域ごとの声と暗騒音の比 -->
        <section class="metric" aria-labelledby="room-band-snr">
          <p class="section-label" id="room-band-snr">{t.bandSnrLabel}</p>
          {#if !filling}
            {#if lowBands.length > 0}
              <ul class="advice">
                {#each lowBands as r (r.hz)}
                  <li><strong>{t.bandSnrLow(formatOctaveBand(r.hz), String(Math.round(r.db!)))}</strong>。{t.bandSnrSource(r.hz)}</li>
                {/each}
              </ul>
            {:else if bandRows.every((r) => r.db !== null)}
              <p class="hint left">{t.bandSnrAllOk(String(BAND_SNR_CALL_DB))}</p>
            {/if}
          {/if}
          <ul class="band-list" class:tentative={filling}>
            {#each bandRows as r (r.hz)}
              <li class="band-row" class:low={!filling && r.db !== null && r.db < BAND_SNR_CALL_DB}>
                <span class="band-name">{formatOctaveBand(r.hz)}</span>
                <span class="band-track" aria-hidden="true">
                  {#if r.db !== null}<span class="band-fill" style:width="{bandRatio(r.db) * 100}%"></span>{/if}
                  <span class="band-line" style:left="{bandRatio(BAND_SNR_CALL_DB) * 100}%"></span>
                </span>
                <span class="band-val">{r.db === null ? t.bandSnrUnknown : `${fmtBand(r.db)} dB`}</span>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if showReverbAdvice || showNoiseAdvice || settled}
        <p class="section-label">{t.adviceLabel}</p>
        {#if showReverbAdvice || showNoiseAdvice}
          <ul class="advice">
            {#if showReverbAdvice}
              {#each t.adviceReverb as a (a)}<li>{a}</li>{/each}
            {/if}
            {#if showNoiseAdvice}
              {#each t.adviceNoise as a (a)}<li>{a}</li>{/each}
            {/if}
          </ul>
        {:else}
          <p class="hint left">{t.adviceNone}</p>
        {/if}
      {/if}

      <!-- 注記はここに畳む。消さずに移す（#29） -->
      <details class="about">
        <summary>{t.aboutLabel}</summary>
        {#if readout.rt60Sec === null}<p class="passive">{t.reverbUnmeasured}</p>{/if}
        {#if reverbTentative}<p class="passive">{t.reverbTentative}</p>{/if}
        {#if readout.snrDb === null}<p class="passive">{t.snrUnmeasured}</p>{/if}
        <p class="passive">{t.snrNote}</p>
        {#if hasBands}<p class="passive">{t.bandSnrNote}</p>{/if}
        <p class="passive">{t.howToNote}</p>
        <p class="passive">{t.passiveNote}</p>
        <p class="device">{t.deviceLabel}: {session.deviceLabel || t.deviceUnknown}</p>
      </details>
    </div>
  </div>
{/if}

<style>
  .metric-row { display: grid; grid-template-columns: 1fr 1fr; gap: 0.8rem; }
  .not-yet { margin-top: 0.4rem; font-size: 0.82rem; font-weight: 700; color: var(--muted); text-align: left; }

  .band-list { margin-top: 0.4rem; list-style: none; }
  .band-list.tentative { opacity: 0.55; }
  .band-row {
    display: grid;
    grid-template-columns: 2.4rem 1fr 3.6rem;
    align-items: center;
    gap: 0.5rem;
    padding: 0.2rem 0;
    font-variant-numeric: tabular-nums;
  }
  .band-name { font-size: 0.72rem; color: var(--muted); text-align: right; }
  .band-track {
    position: relative;
    height: 8px;
    background: var(--track);
    border-radius: 2px;
    overflow: hidden;
  }
  .band-fill { position: absolute; left: 0; top: 0; bottom: 0; background: var(--muted); }
  .band-row.low .band-fill { background: var(--accent); }
  .band-line { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--ink); opacity: 0.6; }
  .band-val { font-size: 0.78rem; font-weight: 700; color: var(--ink); text-align: right; }
  .band-row.low .band-val { color: var(--accent); }

  .hint.left { text-align: left; }

  .metric { margin-top: 0.4rem; }

  .section-label {
    margin-top: 1.2rem;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: var(--muted);
    text-transform: uppercase;
    text-align: left;
  }

  .big {
    margin-top: 0.3rem;
    font-size: 2.4rem;
    font-weight: 900;
    letter-spacing: -0.03em;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
    text-align: left;
  }

  /* 参考値は薄く。確定値と同じ重さで出すと、断りより先に数字が読まれる */
  .big.tentative { color: var(--muted); }

  .unit {
    margin-left: 0.2rem;
    font-size: 1rem;
    font-weight: 700;
    color: var(--muted);
  }

  .rating {
    margin-top: 0.2rem;
    font-size: 0.9rem;
    font-weight: 800;
    text-align: left;
    color: var(--ink);
  }

  .rating[data-rating='long'],
  .rating[data-rating='usable'] { color: var(--amber-ink); }

  .rating[data-rating='too-long'],
  .rating[data-rating='poor'] { color: var(--danger); }

  .target {
    margin-top: 0.35rem;
    font-size: 0.72rem;
    color: var(--body);
    text-align: left;
  }

  .sizes {
    margin-top: 0.5rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }

  .size {
    padding: 0.35rem 0.6rem;
    font-size: 0.72rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--surface);
    color: var(--body);
    cursor: pointer;
  }

  .size.active {
    border-color: var(--accent);
    color: var(--ink);
    font-weight: 700;
  }

  .advice {
    margin-top: 0.4rem;
    padding-left: 1.1rem;
    text-align: left;
    font-size: 0.8rem;
    line-height: 1.7;
    color: var(--body);
  }

  .passive {
    margin-top: 0.35rem;
    font-size: 0.68rem;
    line-height: 1.5;
    color: var(--muted);
    text-align: left;
  }

  .actions { margin-top: 1.1rem; }
</style>
