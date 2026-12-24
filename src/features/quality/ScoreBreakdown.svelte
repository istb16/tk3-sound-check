<script lang="ts">
  import { scoreColor, LABELS, type ScoreLabel } from './scores.ts';
  import { AXIS_MAX, type AudioScores } from './AudioAnalyzer.ts';
  import type { QualityText } from './i18n.ts';

  interface Props {
    scores: AudioScores;
    t: QualityText;
    /** 加工の痕跡により信用できない軸。バッジを付けて明示する */
    unreliable?: ScoreLabel[];
  }

  let { scores, t, unreliable = [] }: Props = $props();
</script>

<div class="panel">
  <p class="panel-label">BREAKDOWN</p>
  <ul class="breakdown">
    {#each LABELS as key}
      {const v = $derived(scores[key])}
      <!-- 棒の長さと色は満点に対する割合で引く。以前は点数をそのまま % にしており、
           30点満点の20点が 20% の赤い棒になっていた -->
      {const pct = $derived(Math.round((v / AXIS_MAX[key]) * 100))}
      <li class="b-row">
        <div class="b-top">
          <span class="b-namewrap">
            <span class="b-name">{t.categoryNames[key]}</span>
            {#if unreliable.includes(key)}
              <span class="b-flag" title={t.provenanceUnreliableTitle}>{t.provenanceUnreliable}</span>
            {/if}
          </span>
          <span class="b-desc">{t.categoryDescs[key]}</span>
          <span class="b-score"><span class="b-val">{v}</span><span class="b-max">/{AXIS_MAX[key]}</span></span>
        </div>
        <div class="b-track">
          <div class="b-fill" style:--v={pct} style:background={scoreColor(pct)}></div>
        </div>
      </li>
    {/each}
  </ul>
</div>

<style>
  .breakdown {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
  }

  .b-row { display: flex; flex-direction: column; gap: 0.35rem; }

  .b-top {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: baseline;
    gap: 0.5rem;
  }

  .b-name {
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--ink);
    letter-spacing: -0.01em;
    white-space: nowrap;
  }

  /* ラベルとバッジの器。.b-name の textContent はラベルのみに保つ */
  .b-namewrap {
    display: inline-flex;
    align-items: baseline;
    gap: 0.35rem;
    white-space: nowrap;
  }

  .b-flag {
    display: inline-block;
    padding: 0.05rem 0.35rem;
    border: 1px solid var(--amber);
    border-radius: 3px;
    font-size: 0.58rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--amber);
    vertical-align: 0.08em;
    white-space: nowrap;
  }

  .b-desc {
    font-size: 0.68rem;
    color: var(--muted);
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .b-val {
    font-size: 0.85rem;
    font-weight: 900;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
    letter-spacing: -0.02em;
    white-space: nowrap;
  }

  .b-score { white-space: nowrap; }

  .b-max {
    margin-left: 0.1rem;
    font-size: 0.68rem;
    font-weight: 600;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .b-track {
    height: 5px;
    background: var(--track);
    border-radius: 9999px;
    overflow: hidden;
  }

  /*
   * 長さは width ではなく translate で出す。幅いっぱいのバーを左へずらし、はみ出した分は
   * .b-track の overflow: hidden で隠す。width を動かすと毎フレーム配置の計算が走るが、
   * translate なら合成だけで済む（scaleX だと右端の丸みが潰れるので使わない）。
   */
  .b-fill {
    height: 100%;
    border-radius: 9999px;
    translate: calc(var(--v) * 1% - 100%) 0;

    /* 動きは「視差効果を減らす」を選んでいない人にだけ付ける */
    @media (prefers-reduced-motion: no-preference) {
      transition: translate 0.7s cubic-bezier(0.4, 0, 0.2, 1);
    }
  }
</style>
