<script lang="ts">
  /**
   * トップページ。**ランチャー**である。
   *
   * 開くのはどれも知っているが月に数回しか使わない人なので、最適化するのは
   * 「説明」ではなく「読まずに撃ち分けられること」。3枚が同じ形・同じ色だと
   * 毎回**読んで**選ばされるので、アイコンの形と色を最大限に散らしてある。
   *
   * タイルは**何を直すための道具か**で2つの群に分けて並べる（マイク・収録／会場・PA）。
   * 群の見出しは読み飛ばしても撃ち分けに困らない小ささに留める——開く人は3つとも
   * 知っているので、見出しは初めての人のための地図であって、選ぶ手順ではない。
   *
   * 375×667（iPhone SE）で全タイルが一画面に収まることが制約である。
   * スクロールしないと選べないランチャーは、いまより遅い。
   * この制約は App.test.ts が機械的に守っている。
   */
  import { SHELL, type Lang } from '../shell/i18n.ts';
  import { navigate } from '../shell/router.svelte.ts';
  import { FEATURES, GROUPS } from '../features/registry.ts';

  let { lang }: { lang: Lang } = $props();
  const s = $derived(SHELL[lang]);

  /** 機能が1つも無い群は出さない（見出しだけの棚を並べない） */
  const groups = GROUPS
    .map((id) => ({ id, features: FEATURES.filter((f) => f.group === id) }))
    .filter((g) => g.features.length > 0);

  /**
   * 本物のリンクとして置きつつ、クリックはルーターで処理する。
   *
   * `<button>` ではなく `<a href>` にしているのは公開サイトだからである——
   * これだけで「長押しでリンクをコピー」「新しいタブで開く」が効くようになる。
   * 修飾キー付きのクリックはブラウザに渡す（新しいタブで開けなくなるため）。
   */
  function go(e: MouseEvent, path: string): void {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  }
</script>

<p class="lead">{s.menuLead}</p>

<div class="groups">
  {#each groups as group (group.id)}
    <section class="group" style="--count: {group.features.length}" aria-labelledby="group-{group.id}">
      <h2 class="group-title" id="group-{group.id}">
        {s.groups[group.id].name}
        <span class="group-summary">{s.groups[group.id].summary}</span>
      </h2>
      <ul class="tiles">
        {#each group.features as feature (feature.id)}
          {@const Icon = feature.icon}
          <li>
            <a
              class="tile"
              href={feature.path}
              style="--tile-accent: {feature.accent}"
              onclick={(e) => go(e, feature.path)}
            >
              <span class="chip"><Icon /></span>
              <span class="tile-body">
                <span class="tile-name">{feature.text[lang].name}</span>
                <span class="tile-summary">{feature.text[lang].summary}</span>
              </span>
              <span class="chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <path d="M9 5l7 7-7 7" stroke="currentColor" stroke-width="2"
                        stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</div>

<style>
  .lead {
    font-size: 0.82rem;
    color: var(--muted);
    text-align: center;
  }

  /* 群を横に並べ、幅が足りなければ折り返す。群の伸び方をタイルの枚数に比例させるので、
     PCでは 1枚の群と3枚の群が1行に収まり、4枚が同じ高さに並ぶ（折り返して歯抜けにしない）。
     タイルの最小幅 250px は、メニューの最大幅 1100px に4枚と間隔が収まる値
     スマホでは群ごとに折り返し、タイルは1列になる */
  .groups {
    display: flex;
    flex-wrap: wrap;
    gap: 0.9rem 0.7rem;
  }

  .group {
    flex: var(--count) 1 calc(var(--count) * 250px + (var(--count) - 1) * 0.7rem);
    min-inline-size: 0;
  }

  /* 見出しは小さく。読まなくても撃ち分けられる、が先に立つ */
  .group-title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.15rem 0.5rem;
    margin-block-end: 0.4rem;
    font-size: 0.78rem;
    font-weight: 800;
    letter-spacing: 0.04em;
    color: var(--ink);
  }

  .group-summary {
    font-size: 0.72rem;
    font-weight: 400;
    letter-spacing: 0;
    color: var(--muted);
  }

  .tiles {
    list-style: none;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
    gap: 0.7rem;
  }

  .tile {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    block-size: 100%;
    padding: 1rem;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--tk-radius);
    text-decoration: none;
    cursor: pointer;
    transition: border-color 0.15s, box-shadow 0.15s, transform 0.1s;
  }

  /* 機能の色を枠や輪郭に使うときの色。暗い配色では地が暗いので明るく寄せる */
  .tile { --tile-ink: var(--tile-accent); }

  @media (prefers-color-scheme: dark) {
    .tile { --tile-ink: color-mix(in oklch, var(--tile-accent) 55%, white); }
  }

  .tile:hover {
    border-color: var(--tile-ink);
    box-shadow: var(--tk-shadow);
  }

  /* 押した手応え。タップできることが指で分かる */
  .tile:active { transform: translateY(1px); box-shadow: none; }
  .tile:focus-visible { outline: 2px solid var(--tile-ink); outline-offset: 2px; }

  /* 色が乗るのはここだけ。文字は白地の上に残すのでコントラストが落ちない
     ——この道具は照明の暗い会場や逆光の窓際で開かれる */
  .chip {
    flex: 0 0 auto;
    inline-size: 56px;
    block-size: 56px;
    padding: 12px;
    border-radius: 14px;
    background: var(--tile-accent);
    color: var(--on-feature);
    display: flex;
  }

  .tile-body {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    /* 長い名前で chip を押し潰さない */
    min-inline-size: 0;
  }

  .tile-name {
    font-size: 1rem;
    font-weight: 800;
    letter-spacing: -0.01em;
    color: var(--ink);
    line-height: 1.3;
  }

  .tile-summary {
    font-size: 0.76rem;
    line-height: 1.5;
    color: var(--body);
  }

  .chevron {
    flex: 0 0 auto;
    margin-inline-start: auto;
    inline-size: 18px;
    block-size: 18px;
    color: var(--line);
    transition: color 0.15s;
  }

  .chevron svg { inline-size: 100%; block-size: 100%; display: block; }

  /* PCで4枚を1行に並べるとタイルが狭くなり、「ボリュームチェック」が途中で折り返す。
     矢印は飾り（タイル全体がリンク）なので、狭いときは矢印を消して名前に幅を譲る */
  .tiles li { container-type: inline-size; }

  @container (max-width: 300px) {
    .chevron { display: none; }
  }
  .tile:hover .chevron { color: var(--tile-ink); }
</style>
