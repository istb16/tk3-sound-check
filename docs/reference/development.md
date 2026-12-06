# 開発者向けの情報

README から移した。コード構成・技術スタック・検証の実行方法。

## 共通層

共通層は使う人が現れてから切り出す方針なので、
[受動リアルタイムモニターの骨格](../design/realtime-monitor.md)のうち
`lib/` に出してあるのはマイクの取り込みと状態機械の2つだけである。
フレーム化と移動窓は共通化していない——予告していたが、2つ書いてみたら形が違った。

## ディレクトリ構成

```
src/
  App.svelte              シェル。ルーティングとヘッダーだけを持つ
  shell/                  機能に依らない層（ルーター・言語・共通CSS。tk-base.css は
                          tk3 apps 共通の土台の写しで、手を加えない）
  pages/                  メニュー
  features/
    registry.ts           機能の一覧。ここに1行足すとメニューとURLが増える
    quality/              音質チェック（解析・採点・画面・アイコン・文言・テスト）
    volume/               ボリュームチェック（測定・画面・アイコン・文言・テスト）
    howling/              ハウリングチェック（検出・画面・アイコン・文言・テスト）
    room/                 ルームチェック（窓と評価・画面・アイコン・文言・テスト）
    balance/              バランスチェック（取り込みと形の差・画面・アイコン・文言・テスト）
    dynamics/             ダイナミクスチェック（区間の分布・画面・アイコン・文言・テスト）
  lib/
    audio/                音の出入り（マイク取り込み・監視の状態機械・WAV）
    dsp/                  信号処理（統計・FFT・スペクトル・ピーク・biquad・
                          聴感補正・オクターブバンド）
    speech/               話し声からの物理量の推定（SNR・残響時間・レベル・
                          帯域の傾斜）。音質チェックとルームチェックが共有する
    stream/               終わりの無い流れの骨組み（フレーム化・移動窓・環状バッファ）
    format.ts             画面に出す数値の整形
  test-support/           テスト専用の合成信号。製品には載らない
```

機能を1つ足すときに触るのは `features/<名前>/` と `features/registry.ts` だけになる。
registry の1行が持つのは URL・文言・コンポーネント・**群・アイコン・色**で、
メニューのタイルと群の見出しはそこから導出される。

`lib/` と `features/` の線引きは**「測り方」か「何と呼ぶか」か**である。
FFT・突出度・オクターブバンドの定義・フレーム化は `lib/`。閾値と、何を発振や
音割れと呼ぶかは各機能が絶対値で持つ——尺度が違うものを共有すると、片方を
動かしたときにもう片方が黙って壊れる。
**解析パイプラインと状態機械は機能ごとに独立させる。** 音質チェックはバッチ
（録って解析して採点）、ハウリング・ボリューム・ルーム・バランス・ダイナミクスは受動リアルタイム（終わりが無く点数も無い）で、
共通の状態機械に乗せると両方が歪むため。

## 技術スタック

- [Svelte 5](https://svelte.dev/) + TypeScript
- [Vite](https://vite.dev/)
- [Vitest](https://vitest.dev/) + Playwright（ブラウザテスト）

TypeScript は 7 系（ネイティブ版の `tsc`）を使う。いま入っている依存には TS 7 を阻むものは無い（`typescript` を peer に取る・TS の JS API を呼ぶパッケージは入っていない）。

型チェックや Lint を足すときは、使う道具が TS 7 に対応しているかを先に確かめる。2026-11 の時点では次の道具が TS 7 を受け付けない（TS 7 は JS API を持たないため）:

- `svelte-check`（4.7.8）: peerDependencies が `typescript: ^5.0.0 || ^6.0.0`。中で TS の JS API（Language Service）を使う。
  そのため依存には入れず、`npm run check` が `npx svelte-check@4.7.9` で別に取って走らせている。
- `typescript-eslint`（8.73.0）: peerDependencies が `typescript: >=4.8.4 <6.1.0`。TS の JS API で型情報を取る。

## 会場側の道具の実測

素材（VCTK）は `npm run fetch-corpus -- --source=vctk-files --limit=90` で取る。
いずれも調整用6話者で決めた定数を、確認用6話者で一度だけ測る。

| コマンド | 対象 | 結果 |
|---|---|---|
| `npm run volume-gate` | ボリューム（拍手・BGM で黙るか。声は CMU Arctic） | [volume-gate.md](../../validation/volume-gate.md) |
| `npm run volume-speech` | ボリューム（話し声の揺れと誤差幅・推移・場所） | [volume-speech.md](../../validation/volume-speech.md) |
| `npm run howling-live` | ハウリング（閉ループで実際に鳴かせる） | [howling-live.md](../../validation/howling-live.md) |
| `npm run room-live` | ルーム（RT60・SNR・帯域ごとの比） | [room-live.md](../../validation/room-live.md) |
| `npm run balance-live` | バランス | [balance-live.md](../../validation/balance-live.md) |
| `npm run dynamics-live` | ダイナミクス | [dynamics-live.md](../../validation/dynamics-live.md) |

音質チェックの検証は [quality-validation.md](quality-validation.md) を参照。
