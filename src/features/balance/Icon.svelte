<script lang="ts">
  /**
   * バランスチェックのアイコン。**グライコのフェーダー**の縮小図である。
   *
   * 縦のつまみが高さを違えて並ぶ。結果を「250帯 +5 dB」のように EQ の操作として
   * 出す道具なので、直す手段そのものを描く。ボリュームチェック（横のレベルバー）、
   * ハウリング（1本だけ立つピーク）、ルーム（減っていく棒）と形で見分けられる。
   */
</script>

<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <!-- 溝 -->
  <g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity="0.45">
    <line x1="5"  y1="3.5" x2="5"  y2="20.5" />
    <line x1="12" y1="3.5" x2="12" y2="20.5" />
    <line x1="19" y1="3.5" x2="19" y2="20.5" />
  </g>
  <!-- つまみ。高さがそろっていないことが「偏り」 -->
  <g fill="currentColor">
    <rect x="2.2"  y="13.5" width="5.6" height="3.4" rx="1.2" />
    <rect x="9.2"  y="6"    width="5.6" height="3.4" rx="1.2" />
    <rect x="16.2" y="10.5" width="5.6" height="3.4" rx="1.2" />
  </g>
</svg>

<style>
  svg {
    inline-size: 100%;
    block-size: 100%;
    display: block;
  }
</style>
