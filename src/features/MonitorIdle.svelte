<script lang="ts">
  /**
   * 受動リアルタイム機能で、まだ計測していないとき（開始前・開始中・失敗）の画面。
   *
   * 何を測るかの説明（note）と開始ボタンだけを出す。失敗していればその理由と
   * 「もう一度試す」に変わる。
   */
  import type { MonitorState } from '../lib/audio/session.svelte.ts';

  let { t, monitorState, errorMsg, onstart }: {
    t: { note: string; startBtn: string; retryBtn: string };
    monitorState: MonitorState;
    errorMsg: string;
    onstart: () => void;
  } = $props();
</script>

<div class="narrow-wrap">
  <div class="panel">
    <p class="note">{t.note}</p>
    {#if monitorState === 'error'}
      <p class="error" role="alert">{errorMsg}</p>
    {/if}
    <button class="btn-primary" onclick={onstart} disabled={monitorState === 'starting'}>
      {monitorState === 'error' ? t.retryBtn : t.startBtn}
    </button>
  </div>
</div>
