<script lang="ts">
  /**
   * ルームチェックのアイコン。**響きが減っていく様子**の縮小図である。
   *
   * 左の太い1本が声、右へ低くなっていく細い列が残響の尾。残響時間はこの尾の
   * 長さそのものなので、測っているものが形に出る。ハウリングチェックの
   * 「1本だけ立つピーク」、ボリュームチェックの「フェーダー」と形で見分けられる
   * よう、棒は下揃えにせず中央から上下に伸ばす（波形の見た目）。
   */
</script>

<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <!-- 声 -->
  <rect x="2.5" y="3" width="2.6" height="18" rx="1.3" fill="currentColor" />
  <!-- 残響の尾。右へ行くほど小さく、薄く -->
  <g fill="currentColor">
    <rect x="7"    y="5.5"  width="2" height="13" rx="1" fill-opacity="0.85" />
    <rect x="10.4" y="7.5"  width="2" height="9"  rx="1" fill-opacity="0.7" />
    <rect x="13.8" y="9"    width="2" height="6"  rx="1" fill-opacity="0.55" />
    <rect x="17.2" y="10.2" width="2" height="3.6" rx="1" fill-opacity="0.45" />
    <rect x="20.4" y="11"   width="1.6" height="2" rx="0.8" fill-opacity="0.35" />
  </g>
</svg>

<style>
  svg {
    inline-size: 100%;
    block-size: 100%;
    display: block;
  }
</style>
