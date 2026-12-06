<script lang="ts">
  /**
   * ボリュームチェック。会場のPA音を拾って、ミキサーで動かした量を数値で見る。
   *
   * 音質チェックとは形が違う。終わりが無く、点数も無く、停止しても何も残らない。
   * だから AppState（idle/recording/analyzing/done）は共有しない。
   *
   * **測っているのは声である。** 会場で鳴っているのはマイクを通した人の声で、間が
   * 空く。無音を混ぜて平均すると数値が喋りの密度で動くので、窓は「実時間の10秒」
   * ではなく「声の10秒」で数える。画面の残り秒数もすべて声の秒数であり、
   * **誰も喋っていない間は減らない**——そう書く。
   */
  import { onDestroy, onMount } from 'svelte';
  import type { Lang } from '../../shell/i18n.ts';
  import { DEFAULT_STALL_MS, MonitorSession } from '../../lib/audio/session.svelte.ts';
  import { T } from './i18n.ts';
  import { monitorErrorMsg } from '../common-text.ts';
  import { formatSigned } from '../../lib/format.ts';
  import {
    VolumeMeter, barRatio, FLOOR_DB, ACTIVE_WINDOW_SEC,
    BAND_MISMATCH_DB, NEAR_CLIP_WARN_SEC, COARSE_BAND_DB,
    type BlockedBy, type HeldReading, type MeterState, type Reference,
    type PlaceReading, type Trend, trendBaseline, trendComparable,
  } from './level.ts';
  import {
    REFERENCE_TOUCH_INTERVAL_MS,
    clearStoredReference, loadReference, saveReference, touchReference,
  } from './storage.ts';

  let { lang }: { lang: Lang } = $props();
  const t = $derived(T[lang]);

  let instantDb   = $state(FLOOR_DB);
  let peakHoldDb  = $state(FLOOR_DB);
  let clipSeconds = $state(0);
  let nearClipSeconds = $state(0);
  /** 窓が満たされるまでに足りない声の秒数。実時間ではない */
  let speechNeededSec = $state(ACTIVE_WINDOW_SEC);
  /** 段差の前の有音フレームが窓から出るまでの声の秒数。0 でなければ数値はまだ動く */
  let settlingSec = $state(0);

  /** いま出してよい差。出せないときは null */
  let diffDb  = $state<number | null>(null);
  let diffZDb = $state<number | null>(null);
  /** 差の誤差幅[dB]。話し声なら ±2dB 前後、一定の音なら ±0.1dB 未満 */
  let diffUncertaintyDb = $state<number | null>(null);
  /** 数値を出せない理由。文面を選ぶためだけに使う */
  let blockedBy = $state<BlockedBy | null>(null);
  /** 声が足りない間ずっと出し続ける、最後に十分な声で測れた差 */
  let held = $state<HeldReading | null>(null);
  /** 声の大きさの推移。基準が無くても出る */
  let trend = $state<Trend>({ points: [], bandDb: 0 });

  /**
   * 基準。**解析器ではなくここが持つ**——中断すると解析器は作り直されるが、基準は
   * 持ち越すのが約束である。解析器へは `adoptReference` で渡し直す。
   */
  let reference = $state<Reference | null>(null);
  /** 基準を測っている最中か。押した時点から先の声10秒ぶんを平均する */
  let capturingRef = $state(false);
  let refRemainingSec = $state(ACTIVE_WINDOW_SEC);
  /**
   * 再開時に基準を捨てた理由。空文字なら捨てていない。
   *
   * 「別のマイクだった」と「同じマイクか確かめられなかった」を分けるのは、
   * 後者で前者の文面を出すと**確かめていないことを断定する**ことになるからである。
   */
  let referenceDropped = $state<'' | 'device-changed' | 'device-unknown'>('');
  /**
   * 復元した基準を測り終えた時刻（epoch ms）。復元していなければ null。
   *
   * **黙って使い始めない。** 復元した基準から始めると `+0.0 dB` 付近から動くので、
   * 取られたことに気づけない——「窓が埋まった時点での自動基準」を却下したのと
   * 同じ事故になる。
   *
   * 古さは復元した瞬間の値で固めず、**時刻を持って毎フレーム数え直す**。固めると、
   * 1時間測り続けたあとも「12分前」と言い続けることになり、古さを判断してもらう
   * ために出している数字がいちばん当てにならなくなる。
   */
  let restoredCapturedAt = $state<number | null>(null);
  /** 上の時刻から数えた古さ[分]。表示用 */
  let restoredAgeMin = $state(0);

  /** 最後に「まだ使っている」を書き戻した時刻。毎フレーム書かないための間引き */
  let lastTouchedAt = 0;

  let meter: VolumeMeter | null = null;

  /**
   * 場所ごとの記録。基準の場所を 0dB として、そのときの差と誤差幅を写して並べる（#16）。
   *
   * **基準と一緒に生まれ、基準と一緒に消える。** 記録は「この基準との差」なので、基準を
   * 消す・取り直す・別のマイクで捨てる、のどれでも意味を失う。中断（画面が消えた）では
   * 基準を持ち越すので、記録も持ち越す。
   */
  interface Place { n: number; diffDb: number; bandDb: number; }
  let places = $state<Place[]>([]);
  let placeSeq = 0;
  /** この場所を測っている最中か。押してから先の声10秒ぶんを平均する（基準と同じ） */
  let capturingPlace = $state(false);
  let placeRemainingSec = $state(ACTIVE_WINDOW_SEC);
  /** 最後に受け取った結果。解析器が作り直されると別物になるので、番号ではなく同一性で見る */
  let lastPlaceResult: PlaceReading | null = null;
  /** 記録しなかった理由。空文字なら問題なし */
  let placeIssue = $state<'' | 'unsettled' | 'different-sound'>('');

  function clearPlaces(): void {
    places = [];
    placeSeq = 0;
    capturingPlace = false;
    placeIssue = '';
  }

  /**
   * 画面を離れている最中か。**「停止を押した」と「画面が消えた」を分けるための旗。**
   *
   * `session.dispose()` は `onStop('user')` を投げる（マイクを確実に閉じるため、
   * 利用者が止めたのと同じ経路を通る）。そのままだと、リロードや画面遷移が
   * 「終わりの宣言」として扱われ、**保存した基準がその場で消える**——この機能が
   * 取り戻そうとしている消え方そのものを、自分で潰すことになる。
   */
  let leavingScreen = false;

  // マイクの開閉と失敗の分類は共有の状態機械に任せる。ここが持つのは測定だけ
  const session = new MonitorSession({
    // A特性の係数はサンプルレート依存なので、レートが確定してからでないと作れない
    onStart: ({ sampleRate, deviceLabel, previousDeviceLabel, resumed }) => {
      meter = new VolumeMeter(sampleRate);
      // 中断からの再開で別のマイクが開いていたら、中断前の基準はもう比較に使えない。
      // 感度が違う機材の値を引き算しても意味の無い数字が出るだけである。
      //
      // **同じ機材だと確かめられないときも破棄する。** マイク名が取れない環境では
      // 両方とも空文字になり、機材が変わっても食い違いを検出できない。そこで基準を
      // 持ち越すと、この道具がいちばん避けたい「意味のある形をした嘘」を出す側に
      // 倒れる。取り直しは声10秒で済むが、別の機材との差は取り返せない
      if (resumed && reference !== null) {
        if (!deviceLabel || !previousDeviceLabel) {
          dropReference('device-unknown');
        } else if (deviceLabel !== previousDeviceLabel) {
          dropReference('device-changed');
        }
      }
      // リロード・画面遷移・タブ破棄で消えたぶんを取り戻す。マイク名が一致し、
      // 期限内のときだけ。**歩いて席を移ったかどうかは分からない**ので、
      // 復元したことは画面に出す
      if (reference === null && !capturingRef) {
        const restored = loadReference(deviceLabel);
        if (restored !== null) {
          reference = restored.reference;
          restoredCapturedAt = Date.now() - restored.ageMs;
          restoredAgeMin = Math.floor(restored.ageMs / 60000);
          referenceDropped = '';
        }
      }
      meter.adoptReference(reference);
    },
    onChunk: (chunk) => {
      if (meter?.push(chunk)) applyState(meter.state);
    },
    onStop: (reason) => {
      meter = null;
      instantDb   = peakHoldDb = FLOOR_DB;
      clipSeconds = nearClipSeconds = 0;
      speechNeededSec = ACTIVE_WINDOW_SEC;
      settlingSec = 0;
      diffDb = diffZDb = diffUncertaintyDb = null;
      blockedBy = null;
      held = null;
      // 測定中だった基準は解析器ごと消える。取り直してもらうしかない——
      // 中断をまたいだフレームを混ぜた平均は、声10秒ぶんの基準ではない
      capturingRef    = false;
      refRemainingSec = ACTIVE_WINDOW_SEC;
      // 中断（stalled）でも起動失敗（failed）でも基準を捨てない。同じ端末・
      // 同じ場所なら、再開しても基準はそのまま比較に使える——そして中断中に
      // 会場の状態は変わっているので、捨てると「さっきと比べてどうか」を
      // 取り戻す手立てが無くなる。**「基準は保持しています」と出した直後に
      // 再開が失敗して黙って捨てる**のが、いちばん質の悪い裏切り方になる。
      //
      // 自分で止めたときだけは捨てる。停止は「この測定は終わり」という唯一の
      // 明確な意思表示なので、**保存したぶんも消す**——消さないと、捨てたはずの
      // 基準が10分以内の再訪で黙って復元される
      if (reason === 'user') {
        reference = null;
        clearPlaces();
        referenceDropped = '';
        restoredCapturedAt = null;
        if (!leavingScreen) clearStoredReference();
      }
    },
    // 画面が消えて計測が止まったとき、固まった「+3.5dB」は正しい測定値と
    // 見分けがつかない。そのままフェーダーを動かされるのが最悪の結末なので、
    // 止まったことを必ず出す
    stallMs: DEFAULT_STALL_MS,
    // 数分の計測を端末のオートロックが殺すのを防ぐだけ。取れなくても失敗にしない
    wakeLock: true,
  });

  const monitorState = $derived(session.state);
  const deviceLabel = $derived(session.deviceLabel);
  /**
   * 端末側のAGCを切れなかった。制約を出しただけで通ったことにはしない——
   * Android にはプラットフォーム層のAGCを無効化できない機種があり、
   * **AGCがONならこの機能そのものが成立しない**。
   */
  const agcStuck = $derived(session.autoGainControl);

  /**
   * 画面に dB を出してよいか。**規則は解析器の側に一本化してある。**
   *
   * 校正されていない絶対 dBFS は単独では何も指していない。意味を持つのは差だけで、
   * 差が正しいのは「声の窓が満たされている かつ 基準がある かつ 基準と同じ音を
   * 測っている」ときだけである。中断からの再開では基準を持ち越すが解析器は作り直す
   * ので、**基準があっても窓は空**——そのまま差を出すとフェーダーを触っていないのに
   * `+7.3 dB` が出て、声10秒かけて真値に寄っていく。基準前の `-32.8`（意味が無い
   * だけ）より質が悪い、意味のある形をした嘘になる。
   */
  const showDb = $derived(diffDb !== null);

  /**
   * 表示がまだ2つのレベルの混合であること。
   *
   * 移動窓の必然であって不具合ではないが、**収束済みの +4.0dB と混合中の
   * +4.0dB は見分けがつかない**。足りないと読まれてもう一段動かされるのが
   * この道具のいちばん重い誤読なので、動いている間はそう書く。
   * 数字自体は消さない——声が揺れる会場では収束中がほぼ常時真になり、
   * 消す設計だと数値が出っぱなしで見えなくなる。
   */
  const settling = $derived(diffDb !== null && settlingSec > 0);

  /**
   * 数値を確定した顔で出してよくない状態。収束中か、基準が混合しているか、
   * 保持している値か。どれも「読んだ値を信じてフェーダーを動かす」のが危ない点で同じ。
   */
  const tentative = $derived(settling || reference?.unsettled === true || held !== null);

  /** 画面の主役に出す差。保持中は保持した値を出す */
  const shownDiffDb = $derived(diffDb ?? held?.diffDb ?? null);

  /** 主役に出している差の誤差幅。保持中は保持した時点のもの */
  const shownBandDb = $derived(diffUncertaintyDb ?? held?.uncertaintyDb ?? null);

  /**
   * 差が誤差幅の中にある。**数字ではなく「変化なし」と出す。**
   *
   * 話し声は、フェーダーに触れていなくても文ごとに大きさが揺れ、声10秒ぶんの平均が
   * ±1〜2.5dB 動く。それを `+1.3 dB` と出していたので「変わっていないのに変わったと
   * 出る」と読まれていた。幅の中の数字は、素材の揺れと見分けがつかないので出さない。
   */
  const withinBand = $derived(
    shownDiffDb !== null && shownBandDb !== null
      // 揺れがほぼ 0 の音（純音・ピンクノイズ）では幅もほぼ 0 になる。表示の刻み(0.1dB)で
      // ±0.0 に丸まる差まで「変わった」と言わないよう、刻みの半分を下限にする
      && Math.abs(shownDiffDb) <= Math.max(shownBandDb, 0.05),
  );

  /** 誤差幅が広い（話し声）。一定の音を流せば細かく読めることを添える */
  const coarse = $derived(shownBandDb !== null && shownBandDb >= COARSE_BAND_DB);

  /** 同じ瞬間の重み付け無しの差。主役とは別物なので、食い違うときだけ出す */
  const bandMismatch = $derived(
    diffDb !== null && diffZDb !== null && Math.abs(diffZDb - diffDb) >= BAND_MISMATCH_DB,
  );

  /** 割れてはいないが入力段が限界に張り付いている。差が縮んでいる可能性がある */
  const nearClipping = $derived(
    nearClipSeconds >= NEAR_CLIP_WARN_SEC && clipSeconds === 0,
  );

  const errorMsg = $derived(monitorErrorMsg(session.errorKind, session.errorDetail, t));

  function dropReference(why: 'device-changed' | 'device-unknown'): void {
    reference = null;
    clearPlaces();
    referenceDropped = why;
    restoredCapturedAt = null;
  }

  function applyState(s: MeterState): void {
    instantDb   = s.instantDb;
    peakHoldDb  = s.peakHoldDb;
    clipSeconds = s.clipSeconds;
    nearClipSeconds = s.nearClipSeconds;
    speechNeededSec = s.activeRemainingSec;
    settlingSec = s.settlingRemainingSec;

    diffDb    = s.diffDb;
    diffZDb   = s.diffZDb;
    diffUncertaintyDb = s.diffUncertaintyDb;
    blockedBy = s.blockedBy;
    held      = s.held;
    trend     = s.trend;

    capturingRef    = s.referenceCapturing;
    refRemainingSec = s.referenceRemainingSec;

    capturingPlace    = s.placeCapturing;
    placeRemainingSec = s.placeRemainingSec;
    if (s.placeResult !== null && s.placeResult !== lastPlaceResult) {
      lastPlaceResult = s.placeResult;
      const r = s.placeResult;
      // 移動の途中で押した・拍手が入った結果は**並べない**。並べると、場所の差として
      // 読まれる数字の中に、場所と関係のない差が混ざる
      if (r.unsettled) placeIssue = 'unsettled';
      else if (r.differentSound) placeIssue = 'different-sound';
      else if (reference !== null) {
        placeIssue = '';
        places = [...places, { n: ++placeSeq, diffDb: r.diffDb, bandDb: r.uncertaintyDb }];
      }
    }
    // 測り終えた基準は自分の側へ写して、そのまま保存する。**保存は自動**——
    // リロードもタブ破棄も予告なく来るので、保存ボタンがあると押し忘れるのは
    // いちばん焦っている本番中になる。信用できない基準（測っている間にレベルが
    // 変わった）は `saveReference` の側で弾く
    if (s.referenceResult !== null && reference === null) {
      reference = s.referenceResult;
      restoredCapturedAt = null;
      lastTouchedAt = Date.now();
      saveReference(reference, deviceLabel);
    }

    if (restoredCapturedAt !== null) {
      restoredAgeMin = Math.floor((Date.now() - restoredCapturedAt) / 60000);
    }

    // **使い続けている間は期限を延ばす。** 測り終えた時刻から数えると、2時間の
    // 本番の途中でタブが落ちたときに、ずっと有効に使っていた基準が期限切れで
    // 復元できない——この機能が防ごうとしている消え方そのものになる
    if (reference !== null) {
      const now = Date.now();
      if (now - lastTouchedAt >= REFERENCE_TOUCH_INTERVAL_MS) {
        lastTouchedAt = now;
        touchReference(deviceLabel);
      }
    }
  }

  const start = (): void => { referenceDropped = ''; void session.start(); };

  /**
   * 画面を開いたらそのまま測り始める。**「測定を開始」の画面は挟まない。**
   *
   * この機能はマイクを開かないと何一つ表示できない——開始前の画面には
   * 押すべきボタンが1つしか無く、読んで決めることも無い。会場でフェーダーの
   * 前に立っている人に、意味のある選択肢の無い画面を1枚踏ませる理由が無い。
   *
   * 失敗したときの画面（説明＋もう一度試す）は残す。自動起動は利用者の操作を
   * 経ていないので、自動再生ポリシーで AudioContext を起こせない開き方
   * （リンクを直接踏んだ直後など）があり、そのときは押してもらう必要がある。
   */
  onMount(start);

  /**
   * 基準の測定を始める。**押した時点のレベルを写すのではない。**
   *
   * 遡る窓を基準にすると、押す前に起きたレベル変化が焼き付く——開始してから
   * 客席へ歩き、着席直後に押すと、窓の半分は歩行中の音である。以後フェーダーに
   * 触れていないのに差が出続け、しかも窓が入れ替わったあとは収束中の断りも
   * 消えるので、確定した数値の顔で出る。押してからの声10秒ぶんで測れば起きない。
   */
  function setReference(): void {
    reference = null;
    clearPlaces();
    restoredCapturedAt = null;
    meter?.beginReference();
    capturingRef = true;
    refRemainingSec = ACTIVE_WINDOW_SEC;
    referenceDropped = '';
    // **保存したぶんもここで捨てる。** 置き換えるつもりで測り始めたのだから、
    // 古いほうが生き残ってはいけない。残すと、測定が中断で流れたときや、
    // 測り終えた基準が信用できず保存されなかったとき（`unsettled`）に、
    // **置き換えたはずの古い基準が次の再開・リロードで戻ってくる**
    clearStoredReference();
  }

  /**
   * 基準を消す。**保存したぶんも消す。**
   *
   * 「この基準は使わない」という意思表示であり、これで消えないなら、このボタンは
   * 何を消しているのか説明できない。
   */
  function clearReference(): void {
    reference = null;
    clearPlaces();
    restoredCapturedAt = null;
    meter?.clearReference();
    capturingRef = false;
    diffDb = diffZDb = diffUncertaintyDb = null;
    held = null;
    clearStoredReference();
  }

  /**
   * 中断からの再開。基準は持ち越す（別のマイクなら onStart が捨てる）。
   *
   * **前回の破棄理由はここで消す。** onStart のガードは基準が無いときに代入ごと
   * 飛ばすので、消さないと「別のマイクが開いたため破棄しました」が、破棄も機材の
   * 変更も起きていない次の再開にそのまま残って再度読み上げられる。
   */
  const resume = (): void => { referenceDropped = ''; void session.start(); };
  const stop  = (): void => session.stop();

  // 画面を離れたらマイクを必ず閉じる。録音インジケータが点いたままになるのは事故。
  // ただしこれは「終わりの宣言」ではないので、保存した基準は残す
  onDestroy(() => { leavingScreen = true; session.dispose(); });

  const fmt = (db: number): string => (db <= FLOOR_DB ? '--' : db.toFixed(1));

  /**
   * この場所を測れるか。基準が混合（測っている間に変わった）なら、どの場所の差も
   * その混合との差になるので測らせない。
   *
   * **画面の移動窓の値は写さない。** 席を移った直後の窓には前の席の声が残っているのに、
   * 段差検出は素材の揺れを超えるまで「収束中」と言わない——実測（VCTK）では移動の
   * 2秒後に収束中でない状態になる話者が大半で、そこで写すと前の席の値が残る。
   * 基準と同じく、押してから先の声10秒ぶんで測る。
   */
  const canMeasurePlace = $derived(
    reference !== null && reference.unsettled !== true && !capturingRef && !capturingPlace,
  );

  function measurePlace(): void {
    if (!canMeasurePlace) return;
    placeIssue = '';
    if (meter?.beginPlace()) {
      capturingPlace = true;
      placeRemainingSec = ACTIVE_WINDOW_SEC;
    }
  }

  function cancelPlace(): void {
    meter?.cancelPlace();
    capturingPlace = false;
  }

  /** 推移の図。縦は 0 の線から ±TREND_RANGE_DB */
  const TREND_RANGE_DB = 9;
  const trendBase = $derived(trendBaseline(trend.points));
  /** 30秒以上前の点が揃って、初めて「30〜60秒前と比べて」と言える（trendComparable） */
  const comparable = $derived(trendComparable(trend.points));
  const trendLast = $derived.by(() => {
    const p = trend.points[trend.points.length - 1];
    return p === null || p === undefined || trendBase === null ? null : p - trendBase;
  });
  const trendY = (dev: number): number => 50 - (Math.max(-TREND_RANGE_DB, Math.min(TREND_RANGE_DB, dev)) / TREND_RANGE_DB) * 50;
  /** 折れ線。声の途切れ（null）で線を切る */
  const trendPath = $derived.by(() => {
    if (trendBase === null) return '';
    const n = 60;
    let d = '';
    let pen = false;
    const offset = n - trend.points.length;
    trend.points.forEach((p, i) => {
      if (p === null) { pen = false; return; }
      const x = ((offset + i) / (n - 1)) * 100;
      d += `${pen ? 'L' : 'M'}${x.toFixed(2)},${trendY(p - trendBase).toFixed(2)} `;
      pen = true;
    });
    return d;
  });

  function removePlace(n: number): void {
    places = places.filter((p) => p.n !== n);
  }

  /**
   * いちばん大きい場所と小さい場所の差。基準の場所（0dB・誤差 0）も含める。
   * 2つの記録の差の誤差は、それぞれの誤差幅の二乗和の平方根で見積もる。
   */
  const spread = $derived.by(() => {
    if (places.length === 0) return null;
    const all = [{ diffDb: 0, bandDb: 0 }, ...places];
    const hi = all.reduce((a, b) => (b.diffDb > a.diffDb ? b : a));
    const lo = all.reduce((a, b) => (b.diffDb < a.diffDb ? b : a));
    return { db: hi.diffDb - lo.diffDb, bandDb: Math.hypot(hi.bandDb, lo.bandDb) };
  });

  /** 差の大きさの表示（符号なし。刻みは誤差幅で決める） */
  const fmtSpread = (db: number, band: number): string =>
    (band >= COARSE_BAND_DB ? Math.round(db * 2) / 2 : db).toFixed(1);

  /**
   * 誤差幅が `COARSE_BAND_DB` 以上のときは 0.5dB 刻みで出す。±2dB の誤差がある値を
   * 0.1dB 刻みで出すと、末尾の桁が動くたびに「変わった」と読まれる。
   */
  const fmtDiff = (db: number, band: number): string =>
    formatSigned(band >= COARSE_BAND_DB ? Math.round(db * 2) / 2 : db);

  /** 誤差幅の表示。広いときは 0.5dB 単位に切り上げる（狭く見せる側に丸めない） */
  const fmtBand = (band: number): string =>
    band >= COARSE_BAND_DB ? (Math.ceil(band * 2) / 2).toFixed(1) : Math.max(0.1, band).toFixed(1);
</script>

{#if monitorState === 'stalled'}
  <div class="narrow-wrap">
    <div class="panel" role="alert">
      <p class="panel-label stalled-label">{t.stalledTitle}</p>
      <p class="note">{t.stalledBody}</p>
      {#if reference !== null}
        <p class="kept">{t.stalledKeepsReference}</p>
      {/if}
      <button class="btn-primary" onclick={resume}>{t.resumeBtn}</button>
    </div>
    <div class="actions">
      <button class="btn-quiet" onclick={stop}>{t.stopBtn}</button>
    </div>
  </div>
{:else if monitorState !== 'listening'}
  <div class="narrow-wrap">
    <div class="panel">
      <p class="note">{t.note}</p>
      {#if monitorState === 'error'}
        <p class="error" role="alert">{errorMsg}</p>
      {/if}
      <button class="btn-primary" onclick={start} disabled={monitorState === 'starting'}>
        {monitorState === 'error' ? t.retryBtn : t.startBtn}
      </button>
    </div>
  </div>
{:else}
  <div class="narrow-wrap">
    <div class="panel readout">
      <p class="panel-label">{t.measuring}</p>

      <!-- AGCがONならこの機能そのものが成立しない。どの数字より先に断る -->
      {#if agcStuck}
        <p class="error" role="alert">{t.agcWarning}</p>
      {/if}

      {#if reference?.unsettled}
        <p class="error" role="status">{t.referenceUnsettled}</p>
      {/if}

      {#if referenceDropped}
        <p class="error" role="alert">
          {referenceDropped === 'device-changed' ? t.referenceDropped : t.referenceUnverified}
        </p>
      {/if}

      <!-- 前回の基準を復元した。黙って使い始めないための一行 -->
      {#if restoredCapturedAt !== null && reference !== null}
        <p class="restored" role="status">{t.restoredReference(restoredAgeMin)}</p>
      {/if}

      <!-- 主役の位置は常に埋める。①基準待ち→②声待ち→③差 と移るとき、途中で
           空くと「終わってしまった」と読まれる -->
      {#if capturingRef}
        <!-- 押した時点から先の声10秒ぶんを測っている。ここは待ってもらうしかない -->
        <p class="state-title">{t.capturingReferenceTitle}</p>
        <p class="big big-count">{t.speechRemaining(Math.ceil(refRemainingSec))}</p>
      {:else if reference === null}
        <!-- 基準は遡らないので、窓が満たされるのを待たずに押せる -->
        <p class="state-title">{t.setReferenceTitle}</p>
      {:else if shownDiffDb !== null && shownBandDb !== null}
        <!-- 収束中と保持中は上下の色を付けない。動いている途中の値・古い値を
             「上がった」と断言する見た目にすると、注意書きより先に色のほうが読まれる。
             誤差幅の中も同じ——揺れと見分けがつかないものを上がった・下がったと言わない -->
        {#if withinBand}
          <p class="big big-word" class:settling={tentative}>{t.noChangeTitle}</p>
          <p class="band-width">{t.withinUncertainty(fmtBand(shownBandDb))}</p>
        {:else}
          <p
            class="big"
            class:settling={tentative}
            class:up={!tentative && shownDiffDb > 0}
            class:down={!tentative && shownDiffDb < 0}
          >
            {fmtDiff(shownDiffDb, shownBandDb)}<span class="unit">dB</span>
          </p>
          <p class="band-width">{t.uncertaintyNote(fmtBand(shownBandDb))}</p>
        {/if}
        {#if held !== null}
          <!-- 保持中。**いつ測った値かを必ず添える**——フェーダーを動かした直後に
               喋りが途切れていると、動かす前の値がここに残る -->
          <p class="settling-note" role="status">{t.heldNote(Math.round(held.ageSec))}</p>
          {#if blockedBy === 'different-sound'}
            <p class="band-note">{t.differentSoundNote}</p>
          {/if}
        {:else if settling}
          <p class="settling-note" role="status">{t.settlingNote(Math.ceil(settlingSec))}</p>
        {/if}
        <!-- 帯域ごとに変化量が違うときだけ、重み付け無しの差を並べる。
             一致しているときに2つ目の数字を出すと、どちらを読むのかが問題になる -->
        {#if bandMismatch && diffZDb !== null}
          <p class="band-note">{t.bandMismatch(formatSigned(diffZDb))}</p>
        {/if}
      {:else if blockedBy === 'different-sound'}
        <!-- 拍手・映像・BGM。ゲートは「大きい側」を通すので、これを出さないと
             拍手を声のつもりで平均した数値が確定した顔で出る -->
        <p class="state-title">{t.differentSoundTitle}</p>
        <p class="hint">{t.differentSoundNote}</p>
      {:else}
        <!-- 声が足りない。残り秒数は**声の秒数**で、誰も喋っていない間は減らない -->
        <p class="state-title">{t.notEnoughSpeechTitle}</p>
        <p class="big big-count">{t.speechRemaining(Math.ceil(speechNeededSec))}</p>
        <!-- 中断から戻ったときの文面は流用しない。話者が黙っただけの場面に
             「保持しています」と出すと、起きていない事故を探させることになる -->
        <p class="hint">{t.referenceSet}</p>
      {/if}

      <!-- 主要なボタンは主役の数字のすぐ下に置く。スマホで最初の画面に入れるため（#29）。
           以前は注記の下（画面の一番下、375×667 で 805px）にあり、スクロールしないと押せなかった -->
      {#if reference === null}
        <div class="actions primary-actions">
          <!-- 基準は押した時点から先の声10秒ぶんで測るので、窓が満たされるのを待つ
               必要が無い。測っている最中の押し直しだけ塞ぐ（残り秒数が巻き戻るだけ） -->
          <button class="btn-primary" onclick={setReference} disabled={capturingRef}>
            {t.setReferenceBtn}
          </button>
          <button class="btn-quiet stop" onclick={stop}>{t.stopBtn}</button>
        </div>
      {:else}
        <!-- 基準を取った後に次に押すのは「この場所を測る」。主役の数字のすぐ下に置く -->
        {#if capturingPlace}
          <p class="place-capturing" role="status">{t.placeCapturing(placeRemainingSec.toFixed(0))}</p>
        {/if}
        <div class="actions place-actions">
          {#if capturingPlace}
            <button class="btn-quiet" onclick={cancelPlace}>{t.cancelPlaceBtn}</button>
          {:else}
            <button class="btn-primary" onclick={measurePlace} disabled={!canMeasurePlace}>
              {t.recordPlaceBtn}
            </button>
          {/if}
        </div>
        <div class="actions primary-actions secondary">
          <button class="btn-quiet" onclick={clearReference}>{t.clearReferenceBtn}</button>
          <button class="btn-quiet stop" onclick={stop}>{t.stopBtn}</button>
        </div>
      {/if}

      <div class="meter" aria-hidden="true">
        <div class="meter-fill" style="width: {barRatio(instantDb) * 100}%"></div>
        {#if peakHoldDb > FLOOR_DB}
          <div class="meter-peak" style="left: {barRatio(peakHoldDb) * 100}%"></div>
        {/if}
      </div>
      <p class="peak-row">
        <span>{t.peakLabel}</span>
        <!-- 差を出していない間は画面に dB を残さない。主役を隠して脇に dB が
             1つだけあると、それが「いまのレベル」として読まれる -->
        <span class="mono">{showDb ? `${fmt(peakHoldDb)} dB` : '--'}</span>
      </p>

      <p class="clip-row" class:clipping={clipSeconds > 0}>
        <span>{t.clipLabel}</span>
        <span class="mono">{clipSeconds > 0 ? t.clipDuration(clipSeconds) : t.clipNone}</span>
      </p>

      <!-- 割れる手前で差が縮む領域。clipSeconds は 0 のままなので、
           これを出さないと警告が何も無いまま数値だけ小さくなる -->
      {#if nearClipping}
        <p class="warn-note" role="status">{t.nearClipWarning(nearClipSeconds)}</p>
      {/if}

      {#if reference !== null && (places.length > 0 || placeIssue !== '')}
        <!-- 場所ごとの記録。記録が無いうちは欄を出さない（使い方は「この数字について」に） -->
        <!-- 場所ごとの記録。基準の場所を 0dB として、席を移りながら並べる -->
        <section class="places" aria-labelledby="places-label">
          <p class="places-label" id="places-label">{t.placesLabel}</p>
          {#if places.length > 0}
            <ul class="place-list">
              <li class="place-row">
                <span class="place-name">{t.referencePlace}</span>
                <span class="place-val">0 dB</span>
              </li>
              {#each places as p (p.n)}
                <li class="place-row">
                  <span class="place-name">{t.placeName(p.n)}</span>
                  {#if Math.abs(p.diffDb) <= Math.max(p.bandDb, 0.05)}
                    <span class="place-val muted">{t.noChangeTitle}（±{fmtBand(p.bandDb)}）</span>
                  {:else}
                    <span class="place-val">{fmtDiff(p.diffDb, p.bandDb)} dB<span class="place-band">±{fmtBand(p.bandDb)}</span></span>
                  {/if}
                  <button class="place-remove" aria-label={t.removePlace(p.n)} onclick={() => removePlace(p.n)}>×</button>
                </li>
              {/each}
            </ul>
            {#if spread !== null}
              <p class="places-spread">
                {spread.db > Math.max(spread.bandDb, 0.05)
                  ? t.placesSpread(fmtSpread(spread.db, spread.bandDb), fmtBand(spread.bandDb))
                  : t.placesSpreadWithin(fmtBand(spread.bandDb))}
              </p>
            {/if}
          {/if}
          {#if placeIssue !== ''}
            <p class="place-issue" role="status">
              {placeIssue === 'unsettled' ? t.placeUnsettled : t.placeDifferentSound}
            </p>
          {/if}
        </section>
      {/if}

      <!-- 声の大きさの推移。基準を取る前から読める（#16） -->
      <section class="trend" aria-labelledby="trend-label">
        <p class="places-label" id="trend-label">{t.trendLabel}</p>
        <svg class="trend-chart" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {#if trendBase !== null}
            <rect x="0" width="100" y={trendY(trend.bandDb)} height={Math.max(0.5, trendY(-trend.bandDb) - trendY(trend.bandDb))} class="trend-band" />
          {/if}
          <line x1="0" x2="100" y1="50" y2="50" class="trend-zero" />
          {#if trendPath}<path d={trendPath} class="trend-line" />{/if}
        </svg>
        <div class="trend-axis" aria-hidden="true"><span>{t.trendAgo}</span><span>{t.trendNow}</span></div>
        {#if comparable && trendLast !== null}
          <p class="trend-read" role="status">
            {Math.abs(trendLast) > trend.bandDb ? t.trendChanged(formatSigned(Math.round(trendLast * 2) / 2)) : t.trendSteady}
          </p>
        {:else}
          <p class="relative-note">{t.trendWaiting}</p>
        {/if}
      </section>


      <!-- 注記はここにまとめて畳む。数字の直下に毎回出すと、主要な表示とボタンが
           最初の画面から押し出される（#29）。消さずに移すだけ——相対値であることなどの約束を担う -->
      <details class="about">
        <summary>{t.aboutLabel}</summary>
        <p class="relative-note">{t.relativeNote}</p>
        {#if reference === null}<p class="relative-note">{t.noReference}</p>{/if}
        <p class="relative-note">{t.leqNote}</p>
        <!-- 話し声のままでも使える。一定の音は「細かく合わせたいとき」の選択肢として添えるだけ -->
        {#if coarse}
          <p class="relative-note">{t.steadySoundHint}</p>
        {/if}
        <p class="relative-note">{t.trendNote}</p>
        {#if reference !== null}<p class="relative-note">{t.placesHint}</p>{/if}
        <p class="device">
          {t.deviceLabel}: {deviceLabel || t.deviceUnknown}
        </p>
      </details>
    </div>

  </div>
{/if}

<style>
  .kept {
    margin-top: 0.7rem;
    font-size: 0.78rem;
    color: var(--body);
  }

  /* 前回の基準を復元したことの断り。警告ではないので error の赤は使わない */
  .restored {
    margin-top: 0.5rem;
    font-size: 0.72rem;
    line-height: 1.5;
    color: var(--body);
    text-align: left;
  }

  /* 変化量が主役。会場では一目で読めることがすべて */
  .big {
    font-size: 3.2rem;
    font-weight: 900;
    letter-spacing: -0.04em;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    color: var(--ink);
  }

  .big.up   { color: var(--danger); }
  .big.down { color: var(--accent); }
  /* 収束中・保持中。数字は残すが、確定した値と同じ顔はさせない */
  .big.settling { color: var(--muted); }

  /* 「変化なし」。数字と同じ位置・同じ重さで出す（主役の位置を空けない） */
  .big-word { font-size: 2.4rem; letter-spacing: 0; }

  .band-width {
    margin-top: 0.4rem;
    font-size: 0.75rem;
    color: var(--body);
    font-variant-numeric: tabular-nums;
  }

  /* 残り秒数。基準を取る前・声が足りないときの主役はこれになる */
  .big-count { font-size: 2.6rem; }

  .state-title {
    font-size: 1rem;
    font-weight: 700;
    color: var(--ink);
  }

  .state-title + .big-count { margin-top: 0.35rem; }

  .unit {
    font-size: 0.9rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    margin-left: 0.3rem;
    color: var(--muted);
  }

  /* 収束中・保持中の断り。数字のすぐ下に出す。読み飛ばされては困る */
  .settling-note {
    margin-top: 0.7rem;
    font-size: 0.72rem;
    font-weight: 700;
    color: var(--ink);
  }

  .band-note,
  .warn-note {
    margin-top: 0.5rem;
    font-size: 0.68rem;
    line-height: 1.5;
    color: var(--danger);
    text-align: left;
  }

  .meter {
    position: relative;
    margin-top: 1.1rem;
    height: 12px;
    background: var(--track);
    border-radius: 2px;
    overflow: hidden;
  }

  .meter-fill {
    height: 100%;
    background: var(--accent);
    transition: width 0.06s linear;
  }

  .meter-peak {
    position: absolute;
    top: 0;
    width: 2px;
    height: 100%;
    background: var(--ink);
  }

  .peak-row,
  .clip-row {
    display: flex;
    justify-content: space-between;
    margin-top: 0.5rem;
    font-size: 0.72rem;
    color: var(--muted);
  }

  .clip-row.clipping { color: var(--danger); font-weight: 700; }

  .mono { font-variant-numeric: tabular-nums; }

  .trend { margin-top: 1.2rem; padding-top: 0.9rem; border-top: 1px solid var(--line); text-align: left; }
  .trend-chart {
    display: block;
    width: 100%;
    height: 72px;
    margin-top: 0.4rem;
    background: var(--track);
    border-radius: 2px;
  }
  .trend-band { fill: var(--accent); opacity: 0.14; }
  .trend-zero { stroke: var(--muted); stroke-width: 0.6; vector-effect: non-scaling-stroke; opacity: 0.7; }
  .trend-line { fill: none; stroke: var(--ink); stroke-width: 1.6; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
  .trend-axis { display: flex; justify-content: space-between; font-size: 0.6rem; color: var(--muted); }
  .trend-read { margin-top: 0.4rem; font-size: 0.85rem; font-weight: 700; color: var(--ink); }

  .places {
    margin-top: 1.2rem;
    padding-top: 0.9rem;
    border-top: 1px solid var(--line);
    text-align: left;
  }

  .places-label {
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--muted);
  }

  .place-list { margin-top: 0.4rem; list-style: none; }

  .place-row {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    padding: 0.4rem 0;
    border-bottom: 1px solid var(--line);
    font-variant-numeric: tabular-nums;
  }

  .place-name { font-size: 0.82rem; font-weight: 700; color: var(--ink); }
  .place-val { margin-left: auto; font-size: 0.9rem; font-weight: 800; color: var(--ink); }
  .place-val.muted { font-size: 0.78rem; font-weight: 600; color: var(--body); }
  .place-band { margin-left: 0.3rem; font-size: 0.7rem; font-weight: 500; color: var(--muted); }

  .place-remove {
    border: none;
    background: none;
    color: var(--muted);
    font-size: 1rem;
    line-height: 1;
    cursor: pointer;
    padding: 0 0.2rem;
  }

  .places-spread { margin-top: 0.5rem; font-size: 0.82rem; font-weight: 700; color: var(--ink); }
  .place-capturing { margin-top: 0.6rem; font-size: 0.82rem; font-weight: 700; color: var(--accent, var(--ink)); }
  .place-issue { margin-top: 0.6rem; font-size: 0.78rem; color: var(--warn, var(--ink)); }

  .relative-note {
    margin-top: 0.35rem;
    font-size: 0.68rem;
    line-height: 1.5;
    color: var(--muted);
    text-align: left;
  }

  .actions {
    margin-top: 1.1rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }

  /* 主役の数字のすぐ下の操作。横に並べて高さを取らない（停止は控えめに） */
  .primary-actions {
    margin-top: 0.9rem;
    flex-direction: row;
  }
  /* .btn-primary は上に余白を持つ（単独で置く前提）。並べるときは揃える */
  .primary-actions > *, .place-actions > * { margin-top: 0; }
  .primary-actions > :first-child { flex: 2; }
  .primary-actions .stop { flex: 1; }
  .place-actions { margin-top: 0.9rem; }
  .primary-actions.secondary { margin-top: 0.5rem; }
  .primary-actions.secondary > :first-child { flex: 1; }

  .about {
    margin-top: 1.2rem;
    padding-top: 0.8rem;
    border-top: 1px solid var(--line);
    text-align: left;
  }
  .about summary {
    cursor: pointer;
    font-size: 0.72rem;
    font-weight: 700;
    color: var(--muted);
    min-block-size: 32px;
    display: flex;
    align-items: center;
  }
</style>
