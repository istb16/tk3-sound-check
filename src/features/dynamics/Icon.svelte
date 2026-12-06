<script lang="ts">
  /**
   * ダイナミクスチェックのアイコン。**コンプレッサーの入出力特性（ニー）**の縮小図である。
   *
   * 斜めの線が閾値で折れて寝る。掛け方を決める材料を出す道具なので、掛けたときの形を描く。
   * ボリューム（横のレベルバー）、ハウリング（1本だけ立つピーク）、ルーム（減っていく棒）、
   * バランス（グライコのつまみ）と形で見分けられる。
   */
</script>

<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <!-- 軸 -->
  <g stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity="0.45">
    <line x1="3.5" y1="20.5" x2="20.5" y2="20.5" />
    <line x1="3.5" y1="20.5" x2="3.5"  y2="3.5" />
  </g>
  <!-- 掛けないときの線（点線） -->
  <line x1="3.5" y1="20.5" x2="20" y2="4" stroke="currentColor" stroke-width="1.2"
        stroke-dasharray="1.5 2" stroke-linecap="round" opacity="0.45" />
  <!-- 掛けたときの線。閾値で折れて寝る -->
  <polyline points="3.5,20.5 12,12 20.5,9" stroke="currentColor" stroke-width="2.2"
            stroke-linecap="round" stroke-linejoin="round" />
  <circle cx="12" cy="12" r="1.7" fill="currentColor" />
</svg>

<style>
  svg {
    inline-size: 100%;
    block-size: 100%;
    display: block;
  }
</style>
