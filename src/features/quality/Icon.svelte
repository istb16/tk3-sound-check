<script lang="ts">
  /**
   * 音質チェックのアイコン。**この道具の画面の縮小図**である。
   *
   * 4軸のレーダーチャート（残響軸を外して5軸から4軸になり、五角形からひし形にした）。
   * 一般的な比喩（★・合格印）にしていないのは、
   * メニューの仕事が「何をする道具か説明する」ではなく「どれがどれか、
   * 読まずに撃ち分ける」だからである。アイコンのシルエットが
   * ひし形／横棒／棘のある山／減っていく棒と最大限に違っていることが唯一の要件で、
   * 意味が読めることは要件ではない（開く人はどれも知っている）。
   *
   * マイクは描けない——3つとも全部マイクを使う道具なので、見分けの役に立たない。
   */
</script>

<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <!-- 外枠のひし形（満点の輪郭） -->
  <polygon
    points="12,3 21,12 12,21 3,12"
    stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" opacity="0.55"
  />
  <!-- 軸 -->
  <g stroke="currentColor" stroke-width="1" opacity="0.35">
    <line x1="12" y1="3" x2="12" y2="21" />
    <line x1="3" y1="12" x2="21" y2="12" />
  </g>
  <!-- 実際の得点。軸ごとに長さが違う（満点ではない）ことが分かる形にする -->
  <polygon
    points="12,5.5 18.5,12 12,16.5 6.8,12"
    fill="currentColor" fill-opacity="0.9"
  />
</svg>

<style>
  svg {
    inline-size: 100%;
    block-size: 100%;
    display: block;
  }
</style>
