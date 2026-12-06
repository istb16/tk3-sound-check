/**
 * 機能の一覧。
 *
 * 機能を1つ足すときに触るのはこのファイルだけになるようにしている——
 * `src/features/<名前>/` にコンポーネント・アイコン・i18n.ts を置き、
 * ここに1行足す。メニューのタイルもルーティングも、この配列から導出される。
 */

import type { Component } from 'svelte';
import type { Lang } from '../shell/i18n.ts';

import QualityCheck from './quality/QualityCheck.svelte';
import HowlingCheck from './howling/HowlingCheck.svelte';
import VolumeCheck from './volume/VolumeCheck.svelte';
import RoomCheck from './room/RoomCheck.svelte';
import BalanceCheck from './balance/BalanceCheck.svelte';
import DynamicsCheck from './dynamics/DynamicsCheck.svelte';

import QualityIcon from './quality/Icon.svelte';
import HowlingIcon from './howling/Icon.svelte';
import VolumeIcon from './volume/Icon.svelte';
import RoomIcon from './room/Icon.svelte';
import BalanceIcon from './balance/Icon.svelte';
import DynamicsIcon from './dynamics/Icon.svelte';

import { T as qualityText } from './quality/i18n.ts';
import { T as howlingText } from './howling/i18n.ts';
import { T as volumeText } from './volume/i18n.ts';
import { T as roomText } from './room/i18n.ts';
import { T as balanceText } from './balance/i18n.ts';
import { T as dynamicsText } from './dynamics/i18n.ts';

/**
 * 機能の群。**何を直すための道具か**で分ける。
 *
 * - `mic` マイク・収録 — 「この入力を通した声はどうか」。直す手段はマイクの位置・
 *   ゲイン・機材
 * - `venue` 会場・PA — 「この部屋で、この鳴らし方で、客席にどう届いているか」。
 *   直す手段はミキサー・EQ・コンプ・スピーカー位置
 *
 * 分ける前は3枚が横並びで、マイクを替えれば直るものと部屋を替えないと直らない
 * ものが同じ棚に並んでいた（#16）。群の名前と説明はシェルの文言（`SHELL.groups`）が持つ。
 */
export type FeatureGroup = 'mic' | 'venue';

/** 群の並び順。メニューはこの順に群を出す */
export const GROUPS: readonly FeatureGroup[] = ['mic', 'venue'];

export interface FeatureText {
  name: string;
  summary: string;
}

export interface Feature {
  id: string;
  /** URL。ルーターはこれで引く */
  path: string;
  /** 名前と一行説明は機能側の i18n が持つ。シェルは機能の文言を知らない */
  text: Record<Lang, FeatureText>;
  component: Component<{ lang: Lang }>;
  /** どの群のタイルとして出すか */
  group: FeatureGroup;
  /**
   * メニューのタイルに出すアイコン。**その機能の画面の縮小図**を描く。
   * 一般的な比喩ではない——メニューの仕事は説明ではなく見分けだから。
   */
  icon: Component;
  /**
   * その機能の色。メニューのタイルと、機能ページの戻るボタン・タイトル下線に使う。
   *
   * **機能ページの中身（バー・ボタン・フォーカスリング）には持ち込まない。**
   * ハウリングの突出度バーもボリュームのレベルバーも、閾値を超えると
   * `--accent` から赤へ変わることで異常を示している。基調色を赤に近づけるほど
   * その変化が読めなくなる。
   *
   * 同じ理由で**赤系は使わない**。赤は「何かがおかしい」専用に予約してある。
   */
  accent: string;
}

/** 並び順がそのまま群の中の並び順になる */
export const FEATURES: Feature[] = [
  {
    id: 'quality',
    path: '/quality',
    text: qualityText,
    component: QualityCheck,
    // このマイクで録れた声を採点する。部屋の残響は採点しない（ルームチェックの担当、#16）
    group: 'mic',
    icon: QualityIcon,
    // 唯一のバッチ処理・唯一の採点なので、既存の基準色をそのまま持たせる
    accent: '#006E80',
  },
  {
    id: 'volume',
    path: '/volume',
    text: volumeText,
    component: VolumeCheck,
    group: 'venue',
    icon: VolumeIcon,
    // 青緑と隣接しつつ明確に別。落ち着いた計測の色
    accent: '#2E4B8F',
  },
  {
    id: 'howling',
    path: '/howling',
    text: howlingText,
    component: HowlingCheck,
    group: 'venue',
    icon: HowlingIcon,
    // 唯一「鳴っている最中に使う」道具なので温度が高い。赤ではないので警告と混ざらない。
    // 琥珀のまま #B86000 だと白地でのコントラストが 4.46 で、戻るボタンの
    // 文字色として 4.5:1 をわずかに割る。一段落として 5.34 にしてある
    accent: '#A85400',
  },
  {
    id: 'room',
    path: '/room',
    text: roomText,
    component: RoomCheck,
    group: 'venue',
    icon: RoomIcon,
    // 残りの色相で、青(222°)とも警告の赤とも離れた紫(280°)。緑は「良い」と読まれるので避けた。
    // 白地でのコントラスト 7.1
    accent: '#7A3D99',
  },
  {
    id: 'balance',
    path: '/balance',
    text: balanceText,
    component: BalanceCheck,
    group: 'venue',
    icon: BalanceIcon,
    // 残りの色相で、琥珀(30°)・青緑(188°)のどちらとも離れたオリーブ(69°)。
    // 緑(107°付近)は「良い」と読まれるので避けた。白地でのコントラスト 5.7
    accent: '#5E6E00',
  },
  {
    id: 'dynamics',
    path: '/dynamics',
    text: dynamicsText,
    component: DynamicsCheck,
    group: 'venue',
    icon: DynamicsIcon,
    // 残りの色相で、紫(280°)と警告の赤(#B00020、349°)の間の赤紫(310°)。紫から 30°、
    // 赤から 39° 離れる。緑(107°付近)は「良い」と読まれるので避けた。白地でのコントラスト 7.1
    accent: '#8D357E',
  },
];

export function findFeature(path: string): Feature | undefined {
  return FEATURES.find((f) => f.path === path);
}
