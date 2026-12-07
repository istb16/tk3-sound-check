<script lang="ts">
  /**
   * 受動リアルタイム機能で、端末が計測を止めたときの画面。
   *
   * 止まった理由と再開・停止のボタンは全機能で同じなので1か所に置く。
   * 機能ごとに足したいもの（ハウリングの止まる前に聞こえた周波数、
   * ボリュームの「基準は残っている」）は children で再開ボタンの上に差し込む。
   */
  import type { Snippet } from 'svelte';
  import type { MonitorText } from './common-text.ts';

  let { t, onresume, onstop, children }: {
    t: Pick<MonitorText, 'stalledTitle' | 'stalledBody' | 'resumeBtn' | 'stopBtn'>;
    onresume: () => void;
    onstop: () => void;
    children?: Snippet;
  } = $props();
</script>

<div class="narrow-wrap">
  <div class="panel" role="alert">
    <p class="panel-label stalled-label">{t.stalledTitle}</p>
    <p class="note">{t.stalledBody}</p>
    {@render children?.()}
    <button class="btn-primary" onclick={onresume}>{t.resumeBtn}</button>
  </div>
  <div class="actions">
    <button class="btn-quiet" onclick={onstop}>{t.stopBtn}</button>
  </div>
</div>
