<script lang="ts">
  /**
   * 使い方の例のページ（`/guide`）。場面ごとの流れと、道具ごとの使い方を並べる。
   *
   * 機能ページの下の「使い方の例を見る」から `/guide#<id>` で飛んでくるので、
   * 開いたときにハッシュの節までスクロールする。道具の一覧は registry から引く
   * （機能を足したら、文言を guide-text.ts に足すだけでここに並ぶ）。
   */
  import { onMount } from 'svelte';
  import type { Lang } from '../shell/i18n.ts';
  import { navigate } from '../shell/router.svelte.ts';
  import { FEATURES } from '../features/registry.ts';
  import { GUIDE } from './guide-text.ts';

  let { lang }: { lang: Lang } = $props();
  const g = $derived(GUIDE[lang]);
  const byId = (id: string) => FEATURES.find((f) => f.id === id);

  onMount(() => {
    const id = location.hash.slice(1);
    if (!id) return;
    // 描画が終わってから飛ぶ
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  });

  function open(e: MouseEvent, path: string): void {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  }
</script>

<div class="guide">
  <p class="lead">{g.lead}</p>

  <h2 class="section">{g.scenariosLabel}</h2>
  {#each g.scenarios as sc (sc.title)}
    <section class="panel scenario">
      <h3>{sc.title}</h3>
      <p class="sc-lead">{sc.lead}</p>
      <ol class="steps">
        {#each sc.steps as st, i (i)}
          {const f = $derived(byId(st.tool))}
          <li>
            {#if f}
              <a class="tool" href={f.path} style="--tool-accent: {f.accent}" onclick={(e) => open(e, f.path)}>{f.text[lang].name}</a>
            {/if}
            <span>{st.text}</span>
          </li>
        {/each}
      </ol>
    </section>
  {/each}

  <h2 class="section">{g.featuresLabel}</h2>
  {#each FEATURES as f (f.id)}
    {const d = $derived(g.features[f.id])}
    {#if d}
      <section class="panel feature" id={f.id} style="--tool-accent: {f.accent}">
        <h3><span class="dot" aria-hidden="true"></span>{f.text[lang].name}</h3>
        <p class="sc-lead">{f.text[lang].summary}</p>
        <dl>
          <dt>{g.whenLabel}</dt>
          <dd><ul>{#each d.when as x (x)}<li>{x}</li>{/each}</ul></dd>
          <dt>{g.stepsLabel}</dt>
          <dd><ol>{#each d.steps as x (x)}<li>{x}</li>{/each}</ol></dd>
          <dt>{g.readLabel}</dt>
          <dd><ul>{#each d.read as x (x)}<li>{x}</li>{/each}</ul></dd>
          <dt>{g.cannotLabel}</dt>
          <dd><ul>{#each d.cannot as x (x)}<li>{x}</li>{/each}</ul></dd>
        </dl>
        <a class="open" href={f.path} onclick={(e) => open(e, f.path)}>{g.openTool} →</a>
      </section>
    {/if}
  {/each}
</div>

<style>
  .guide { display: flex; flex-direction: column; gap: 0.9rem; text-align: left; }
  .lead { font-size: 0.86rem; line-height: 1.7; color: var(--body); }
  .section {
    margin-top: 0.6rem;
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .panel { text-align: left; }
  h3 { font-size: 1rem; font-weight: 800; color: var(--ink); display: flex; align-items: center; gap: 0.45rem; }
  .dot { inline-size: 10px; block-size: 10px; border-radius: 3px; background: var(--tool-accent); flex: none; }
  .sc-lead { margin-top: 0.3rem; font-size: 0.8rem; line-height: 1.6; color: var(--body); }
  .steps { margin-top: 0.6rem; padding-left: 1.2rem; display: flex; flex-direction: column; gap: 0.55rem; }
  .steps li { font-size: 0.82rem; line-height: 1.6; color: var(--ink); }
  .tool {
    display: inline-block;
    margin-right: 0.35rem;
    padding: 0 0.45rem;
    border: 1px solid var(--tool-accent);
    border-radius: 999px;
    color: var(--tool-accent);
    font-size: 0.72rem;
    font-weight: 800;
    text-decoration: none;
  }
  dl { margin-top: 0.5rem; }
  dt { margin-top: 0.6rem; font-size: 0.66rem; font-weight: 800; letter-spacing: 0.06em; color: var(--muted); }
  dd ul, dd ol { margin-top: 0.2rem; padding-left: 1.2rem; }
  dd li { font-size: 0.82rem; line-height: 1.6; color: var(--ink); }
  .open { display: inline-block; margin-top: 0.8rem; font-size: 0.82rem; font-weight: 800; color: var(--tool-accent); }
  .feature { scroll-margin-top: 1rem; }
  @media (prefers-color-scheme: dark) {
    .tool, .open { color: color-mix(in oklch, var(--tool-accent) 55%, white); border-color: color-mix(in oklch, var(--tool-accent) 55%, white); }
  }
</style>
