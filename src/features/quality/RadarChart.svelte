<script lang="ts">
  import { scoreColor } from './scores.ts';

  interface Point { x: number; y: number; }

  interface Props {
    scores?: Record<string, number>;
    labels?: string[];
    displayLabels?: string[];
    /**
     * 軸ごとの満点。点を満点に対する割合で置くために要る。
     *
     * 以前は渡しておらず、点数を「100点満点のうちの値」として置いていた——25点満点の
     * 20点が中心から2割の位置に描かれ、色も赤になっていた。省略すると 100 とみなす。
     */
    maxes?: Record<string, number>;
    size?: number;
  }

  let { scores = {}, labels = [], displayLabels, maxes = {}, size = 260 }: Props = $props();

  /** 満点に対する割合[%]。色の段階（scoreColor）も同じ尺度で引く */
  const pct = (key: string): number => ((scores[key] ?? 0) / (maxes[key] ?? 100)) * 100;
  const axisLabels = $derived(displayLabels ?? labels);

  const levels = 4;

  const cx   = $derived(size / 2);
  const cy   = $derived(size / 2);
  const r    = $derived(size * 0.36);
  const step = $derived(labels.length > 0 ? 360 / labels.length : 0);

  function toXY(angle: number, radius: number): Point {
    const rad = (angle - 90) * (Math.PI / 180);
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
  }

  const gridPolygons = $derived(
    Array.from({ length: levels }, (_, i) => {
      const ratio = (i + 1) / levels;
      return labels.map((_, j) => toXY(j * step, r * ratio));
    })
  );

  const axes = $derived(
    labels.map((_, i) => ({
      end:      toXY(i * step, r),
      labelPos: toXY(i * step, r * 1.22),
      label:    axisLabels[i] ?? labels[i],
    }))
  );

  const dataPoints = $derived(
    labels.map((key, i) => {
      const val = pct(key) / 100;
      return toXY(i * step, r * Math.max(val, 0.02));
    })
  );

  function polyStr(pts: Point[]): string {
    return pts.map((p) => `${p.x},${p.y}`).join(' ');
  }
</script>

<svg width={size} height={size} viewBox="0 0 {size} {size}" aria-hidden="true">
  {#each gridPolygons as pts, lvl}
    <polygon
      points={polyStr(pts)}
      style:fill={lvl === levels - 1 ? 'var(--surface-alt)' : 'none'}
      style:stroke="var(--track)"
      stroke-width="1"
    />
  {/each}

  {#each axes as ax}
    <line x1={cx} y1={cy} x2={ax.end.x} y2={ax.end.y} style:stroke="var(--track)" stroke-width="1" />
    <text
      x={ax.labelPos.x}
      y={ax.labelPos.y}
      text-anchor="middle"
      dominant-baseline="middle"
      font-size="10"
      font-weight="600"
      letter-spacing="0.04em"
      style:fill="var(--body)"
      font-family="system-ui, sans-serif"
      style:text-transform="uppercase"
    >{ax.label}</text>
  {/each}

  <polygon
    points={polyStr(dataPoints)}
    style:fill="color-mix(in srgb, var(--score-good) 12%, transparent)"
    style:stroke="var(--score-good)"
    stroke-width="2"
    stroke-linejoin="round"
  />

  {#each dataPoints as pt, i}
    {const val = $derived(pct(labels[i]))}
    <circle cx={pt.x} cy={pt.y} r="4.5" style:fill={scoreColor(val)} style:stroke="var(--surface)" stroke-width="1.5" />
  {/each}
</svg>
