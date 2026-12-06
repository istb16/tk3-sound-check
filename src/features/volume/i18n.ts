import type { Lang } from '../../shell/i18n.ts';
import { MONITOR, type MonitorText } from '../common-text.ts';

/** 共通の9個（停止・再開・止まった・マイク名・失敗）は MonitorText が持つ */
export type VolumeText = MonitorText & {
  name: string;
  summary: string;
  /**
   * 何をする（しない）機能かの説明。
   *
   * 画面を開くとそのまま測り始めるので、**通常は誰も読まない**——出るのは
   * 起動に失敗したときと、自分で停止したあとだけである。読まれないから
   * 削るのではなく、その2つの画面には他に読むものが無いから残している。
   */
  note: string;
  /** 起動に失敗したとき／自分で止めたあとの、測り始めるボタン */
  startBtn: string;
  /** 中断しても基準は残っていることの断り */
  stalledKeepsReference: string;
  /** 再開したら別のマイクだった。基準は比較に使えない */
  referenceDropped: string;
  /**
   * 再開したが、同じマイクかを確かめられなかった。
   *
   * マイク名が取れない環境では食い違いを検出しようが無い。**確かめられないときは
   * 破棄する側に倒す**——取り直しは10秒で済むが、別の機材との差は取り返せない。
   */
  referenceUnverified: string;
  setReferenceBtn: string;
  clearReferenceBtn: string;
  /** 窓が埋まって、まだ基準が無いときの見出し */
  setReferenceTitle: string;
  /**
   * 基準を測っている最中の見出し。残り秒数は speechRemaining を使う。
   *
   * 基準は押した時点から先の「声10秒ぶん」で測る。遡って測ると押す前のレベル変化が
   * 焼き付くので、ここは待ってもらうしかない。
   */
  capturingReferenceTitle: string;
  /** 基準を取る前の案内 */
  noReference: string;
  /**
   * 声が足りなくて数値を出せないときの見出し。
   *
   * 間・休憩・無音。窓は有音フレームで数えるので、誰も喋っていない間は進まない。
   */
  notEnoughSpeechTitle: string;
  /**
   * 基準を取ったときと違う音を測っているときの見出しと説明。
   *
   * 拍手・映像・BGM だけの区間。ゲートは「大きい側」を通すので、これが無いと
   * 拍手を声のつもりで平均して、確定した顔で誤った差を出す。
   */
  differentSoundTitle: string;
  differentSoundNote: string;
  /**
   * 保持している数値の但し書き。**経過秒は実時間である。**
   *
   * フェーダーを動かした直後に喋りが途切れていることは普通にあるので、そこで
   * 数値を消すと動かした量を確認する手段がその場で無くなる。残す代わりに、
   * いつ測った値かを必ず添える。
   */
  heldNote: (sec: number) => string;
  /**
   * 前回の基準を localStorage から復元して使っていることの断り。
   *
   * 黙って使い始めない。取られたことに気づけない基準は、`+0.0 dB` から始まって
   * しまうぶん、基準が無いことより質が悪い。
   *
   * **経過分は測り終えてからの実時間で、画面に出している間ずっと増える。**
   * 復元した瞬間の値で固めると、1時間測り続けたあとも「12分前」と言い続けることに
   * なる。古さを判断してもらうために出している数字が、いちばん古くなった頃に
   * いちばん嘘をつく。1分未満は分で言えないので、そう書く。
   */
  restoredReference: (minutes: number) => string;
  /**
   * 声が足りないときに、基準そのものは在ることを伝える一行。
   *
   * `stalledKeepsReference`（「基準は保持しています」）を流用しない——あちらは
   * 中断から戻ったときの文面で、**何かが起きて助かった**ことを含意する。
   * 話者が黙っただけの場面に出すと、起きていない事故を探させることになる。
   */
  referenceSet: string;
  peakLabel: string;
  leqNote: string;
  /**
   * 表示がまだ収束していないときの断りと、確定までの**声の秒数**。
   *
   * 移動窓は、フェーダーを動かした直後は操作前と操作後の混合になる。+6dB 動かした
   * 声5秒ぶん後の表示は理論値どおり +4.0dB で、**収束済みの +4.0dB と見分けが
   * つかない**。読んで足りないと判断されると、そのぶん行き過ぎる。
   *
   * **秒数が実時間ではないことを文面で言い切る。** この数字は「次の操作をして
   * いいのはいつか」を決めるために読まれるので、壁時計と取り違えられるのが
   * いちばん重い誤読になる。
   */
  settlingNote: (sec: number) => string;
  /**
   * A特性の差とZ特性の差が食い違ったときの断り。
   *
   * 「差は正しい」が成り立つのは全帯域が一律に動いたときだけで、低域だけを
   * 動かす操作では主役の数字が実際の変化を小さく見せる。
   */
  bandMismatch: (signedDb: string) => string;
  /**
   * 差が誤差幅の中にあるときに、数字の代わりに主役の位置に出す語。
   *
   * 話し声は文ごとに大きさが揺れるので、声10秒ぶんの平均はフェーダーに触れて
   * いなくても ±1〜2.5dB 動く。その範囲の数字を出すと「変わっていないのに
   * 変わった」と読まれる。
   */
  noChangeTitle: string;
  /** 「変化なし」の下に添える、見分けられない幅。引数は表示用に整形した幅 */
  withinUncertainty: (band: string) => string;
  /** 数字を出しているときに添える誤差幅 */
  uncertaintyNote: (band: string) => string;
  /**
   * 誤差幅が広い（話し声で測っている）ときの案内。
   *
   * **一定の音を流すのは必須ではない。** 話し声のままでも 2〜3dB の操作は読める。
   * 0.1dB 単位で合わせたいときの選択肢として添えるだけで、モードの切り替えも無い。
   * この道具は自分で音を出さない（ハウリングの理由）ので、流すのは卓や別の端末から。
   */
  steadySoundHint: string;
  /** 入力段が限界に近い。割れてはいないが差が縮む */
  nearClipWarning: (sec: number) => string;
  /** 端末側のAGCを切れなかった。レベル比較そのものが成立しない */
  agcWarning: string;
  /**
   * 基準を測っている10秒の中でレベルが変わった。
   *
   * 遡らないだけでは足りない——測っている最中に変われば、やはり混合した基準が
   * 焼き付く。窓が入れ替われば収束中の断りは消えるので、これが無いと確定した
   * 数値の顔で誤った差が出続ける。
   */
  referenceUnsettled: string;
  /**
   * 窓が満たされるまでに足りない**声の秒数**。
   *
   * 壁時計ではないので、誰も喋っていない間は減らない。壁時計に換算するには未来の
   * 喋りの密度を予測することになり、外れる。
   *
   * **間が長引くとこの数字は増える。** 窓の古いほうから声が落ちていくので、
   * 足りない秒数は本当に増えていく。会場で起きていること——さっきの声はもう
   * 古すぎて使えない——をそのまま映しているので、止めない。
   * 「声が」で始めているのは、これを壁時計のカウントダウンとして読ませないためで、
   * 増えても文面として嘘にならない。
   */
  speechRemaining: (sec: number) => string;
  clipLabel: string;
  /**
   * 音割れの量。「回数」ではなく時間で持つ——クリップした波形は半周期ごとに
   * 閾値を下回るので、突入を数えると桁が壊れる（level.ts の clipSeconds 参照）。
   */
  clipDuration: (sec: number) => string;
  clipNone: string;
  measuring: string;
  /** 相対値であることの断り。絶対音圧と誤解されると判断を誤る */
  relativeNote: string;
  /**
   * 場所ごとの記録（客席の場所ごとの音量差）。#16
   *
   * 基準の場所を 0dB として、席を移りながら記録して並べる。同じ端末どうしの差なので、
   * マイク感度が分からなくても場所の間の差は正しい。
   */
  /** 声の大きさの推移（基準なしで読める表示）。#16 */
  trendLabel: string;
  trendAgo: string;
  trendNow: string;
  /** 最新の点が帯の外。db は符号付き */
  trendChanged: (db: string) => string;
  trendSteady: string;
  trendWaiting: string;
  trendNote: string;
  /** 注記をまとめて畳む欄の見出し */
  aboutLabel: string;
  placesLabel: string;
  recordPlaceBtn: string;
  /** 測っている最中。残りは声の秒数 */
  placeCapturing: (sec: string) => string;
  cancelPlaceBtn: string;
  /** 測っている間にレベルが変わったので記録しなかった */
  placeUnsettled: string;
  /** 基準と違う音だったので記録しなかった */
  placeDifferentSound: string;
  placesHint: string;
  placeName: (n: number) => string;
  referencePlace: string;
  removePlace: (n: number) => string;
  /** 記録した場所の中で、いちばん大きい場所と小さい場所の差（基準の場所を含む） */
  placesSpread: (db: string, band: string) => string;
  placesSpreadWithin: (band: string) => string;
};

export const T: Record<Lang, VolumeText> = {
  ja: {
    ...MONITOR.ja,
    name:    'ボリュームチェック',
    summary: '会場の音量を測り、ミキサーで動かした量を数値で見る。',
    note:
      '会場でPAから流れている音をマイクで拾い続け、「基準を計測する」を押した時点からの' +
      '変化量を dB で表示します。フェーダーをどれだけ動かしたかが数値で見えます。\n' +
      '平均するのは声が出ている時間だけです（間は数えません）。\n' +
      'マイクの感度が判別できないため、実際の音圧（dBA）は原理的に出せません。',
    startBtn:          '測定を開始',
    resumeBtn:         '測定を再開',
    stalledBody:
      '端末の画面が消えると、ブラウザがマイクの取り込みを止めます。' +
      '固まった数字を出し続けるより、止まったことをお伝えします。\n' +
      '再開すると測り直します（平均が安定するまで声10秒ぶんかかります）。',
    stalledKeepsReference: '基準は保持しています。',
    referenceDropped:
      '再開したときに別のマイクが開いたため、基準を破棄しました。取り直してください。',
    referenceUnverified:
      '再開したときに同じマイクかを確認できなかったため、基準を破棄しました。取り直してください。',
    setReferenceBtn:   '基準を計測する',
    clearReferenceBtn: '基準を消す',
    setReferenceTitle: '基準を取ってください',
    capturingReferenceTitle: '基準を測っています',
    noReference:
      '「基準を計測する」を押すと、そこから声10秒ぶんの平均を基準にして、変化量を表示します。',
    notEnoughSpeechTitle: '声が足りません',
    differentSoundTitle:  '基準と違う音を測っています',
    differentSoundNote:
      '拍手・映像・BGM など、基準を取ったときと違う音が主になっています。' +
      '声が戻れば数値も戻ります。',
    heldNote:          (sec) => `${sec} 秒前の声で測った値です`,
    restoredReference: (min) =>
      `前回の基準を使っています（${min < 1 ? '1分以内' : `${min}分前`}）。` +
      'マイクを動かした・場所を変えた場合は取り直してください。',
    referenceSet:      '基準は取れています。',
    peakLabel:         'ピーク',
    leqNote:           '直近の声10秒ぶんの平均（A特性）',
    settlingNote:      (sec) =>
      `レベルが変わりました。声があと ${sec} 秒ぶんで確定します（この数値はまだ動きます）`,
    bandMismatch:      (db) => `広帯域では ${db} dB。帯域ごとに変化量が違うため、この数値だけでは読めません。`,
    noChangeTitle:     '変化なし',
    withinUncertainty: (band) => `±${band} dB より小さい変化は、声の揺れと見分けられません`,
    uncertaintyNote:   (band) => `誤差 ±${band} dB`,
    steadySoundHint:
      '話し声は文ごとに大きさが揺れるため、2〜3dB より細かい変化は読めません。' +
      '細かく合わせたいときは、ピンクノイズなど一定の音を卓から流して基準を取ると 0.1dB 単位で読めます' +
      '（流さなくても使えます）。',
    nearClipWarning:   (sec) =>
      `入力が限界に近い状態が直近10秒のうち ${sec.toFixed(1)} 秒ありました。` +
      '端末のマイクが飽和すると、変化量が実際より小さく出ます。',
    agcWarning:
      'この端末は自動ゲイン調整を切れませんでした。端末が音量を勝手に戻すため、' +
      '変化量は信用できません。',
    referenceUnsettled:
      '基準を測っている間にレベルが変わりました。この基準からの差は信用できません。' +
      '取り直してください。',
    speechRemaining:     (sec) => `声があと ${sec} 秒ぶん`,
    clipLabel:         '音割れ',
    clipDuration:      (sec) => `直近10秒のうち ${sec.toFixed(1)} 秒`,
    clipNone:          'なし',
    measuring:         '測定中',
    trendLabel:     '声の大きさの推移（直近60秒）',
    trendAgo:       '60秒前',
    trendNow:       'いま',
    trendChanged:   (db) => `30〜60秒前より ${db} dB`,
    trendSteady:    '30〜60秒前と比べて、声の揺れの範囲内です。',
    trendWaiting:   '声が30秒ぶん以上たまると、30〜60秒前との比較が出ます。',
    trendNote:
      '基準を取らなくても読めます。0 の線は 30〜60秒前の中央値、帯は大きさが変わっていない声でも上下する幅です。' +
      '帯から出たまま戻らなければ、大きさが変わっています。線は声10秒の平均なので、操作は10秒かけて登る坂に見えます。',
    aboutLabel: 'この数字について',
    placesLabel:    '場所ごとの記録（基準の場所を 0 dB として）',
    recordPlaceBtn: 'この場所を測る',
    placeCapturing: (sec) => `この場所を測っています… 声あと ${sec} 秒ぶん`,
    cancelPlaceBtn: 'やめる',
    placeUnsettled: '測っている間にレベルが変わったので記録しませんでした。席に着いたまま、もう一度測ってください。',
    placeDifferentSound: '基準と違う音（拍手・音楽など）を測っていたので記録しませんでした。声のときにもう一度測ってください。',
    placesHint:
      '席を移って座ってから「この場所を測る」を押すと、そこから声10秒ぶんで基準の場所との差を測ります。' +
      'スピーカーにいちばん近い席・遠い席・端の席を測ると、客席の中での音量の差が分かります。' +
      '同じ端末どうしの差なので、マイクの感度が分からなくても正しく比べられます。',
    placeName:      (n) => `場所${n}`,
    referencePlace: '基準の場所',
    removePlace:    (n) => `場所${n}を消す`,
    placesSpread:   (db, band) => `いちばん大きい場所と小さい場所の差: ${db} dB（誤差 ±${band} dB）`,
    placesSpreadWithin: (band) => `記録した場所の差は、すべて誤差（±${band} dB）の範囲内です。`,
    relativeNote:
      '表示は相対値です。マイクが校正されていないため dB(A) ではありません。',
    errorFailed:    (msg) => `測定を開始できませんでした: ${msg}`,
  },
  en: {
    ...MONITOR.en,
    name:    'Volume Check',
    summary: 'See how much a fader move changed the level in the venue.',
    note:
      'It listens to what the PA is playing and shows how far the level has moved, in dB, ' +
      'from the moment you press "Measure reference". You can see exactly how much a fader move changed.\n' +
      'The microphone sensitivity cannot be determined, so absolute sound pressure (dBA) ' +
      'is impossible in principle.\n' +
      'Only the time someone is speaking is averaged; the pauses are not counted.',
    startBtn:          'Start measuring',
    resumeBtn:         'Resume measuring',
    stalledBody:
      'When the screen turns off, the browser stops capturing from the microphone. ' +
      'Rather than keep showing a frozen number, we tell you it stopped.\n' +
      'Resuming starts a fresh measurement (the average needs 10 s of speech to settle).',
    stalledKeepsReference: 'Your reference has been kept.',
    referenceDropped:
      'A different microphone opened on resume, so the reference was dropped. Set it again.',
    referenceUnverified:
      'We could not confirm the same microphone came back on resume, so the reference was dropped. Set it again.',
    setReferenceBtn:   'Measure reference',
    clearReferenceBtn: 'Clear reference',
    setReferenceTitle: 'Set a reference',
    capturingReferenceTitle: 'Measuring the reference',
    noReference:
      'Press "Measure reference" to average the next 10 seconds of speech and show the change from there.',
    notEnoughSpeechTitle: 'Not enough speech',
    differentSoundTitle:  'This is not the sound you set the reference on',
    differentSoundNote:
      'Applause, video or music is mostly what is coming through now, not the voice the ' +
      'reference was set on. The number comes back when the speech does.',
    heldNote:          (sec) => `Measured on speech ${sec} s ago`,
    restoredReference: (min) =>
      `Using your previous reference (${min < 1 ? 'under a minute' : `${min} min`} ago). ` +
      'Set it again if the microphone or your position has moved.',
    referenceSet:      'Your reference is set.',
    peakLabel:         'Peak',
    leqNote:           'Average of the last 10 s of speech (A-weighted)',
    settlingNote:      (sec) =>
      `The level changed. ${sec} more seconds of speech until this settles ` +
      '(the number is still moving)',
    bandMismatch:      (db) => `Broadband it is ${db} dB. The change is not the same across the spectrum, so this number alone does not tell you.`,
    noChangeTitle:     'No change',
    withinUncertainty: (band) => `Changes smaller than ±${band} dB cannot be told apart from the natural swing of the voice`,
    uncertaintyNote:   (band) => `±${band} dB`,
    steadySoundHint:
      'Speech gets louder and quieter from sentence to sentence, so changes finer than 2–3 dB cannot be read. ' +
      'To set levels finely, play a steady sound such as pink noise from the desk and take the reference on it; ' +
      'it then reads to 0.1 dB (you do not have to).',
    nearClipWarning:   (sec) =>
      `The input was near its limit for ${sec.toFixed(1)} s of the last 10 s. ` +
      'If the phone microphone saturates, the change reads smaller than it really is.',
    agcWarning:
      'This device would not turn off automatic gain control. It moves the level back on its own, ' +
      'so the change shown cannot be trusted.',
    referenceUnsettled:
      'The level changed while the reference was being measured, so the change shown from it ' +
      'cannot be trusted. Set the reference again.',
    speechRemaining:     (sec) => `${sec} s of speech to go`,
    clipLabel:         'Clipping',
    clipDuration:      (sec) => `${sec.toFixed(1)} s of the last 10 s`,
    clipNone:          'none',
    measuring:         'Measuring',
    trendLabel:     'Voice level over the last 60 s',
    trendAgo:       '60 s ago',
    trendNow:       'now',
    trendChanged:   (db) => `${db} dB versus 30–60 s ago`,
    trendSteady:    'Within the natural sway of the voice compared with 30–60 s ago.',
    trendWaiting:   'Once there is more than 30 s of voice, a comparison with 30–60 s ago appears.',
    trendNote:
      'Readable without a reference. The 0 line is the median of 30–60 s ago; the band is how much an unchanged ' +
      'voice moves up and down. If the line leaves the band and stays out, the level has changed. The line is a ' +
      '10 s voice average, so a fader move shows as a 10 s ramp.',
    aboutLabel: 'About these numbers',
    placesLabel:    'Places (the reference place is 0 dB)',
    recordPlaceBtn: 'Measure this place',
    placeCapturing: (sec) => `Measuring this place… ${sec} s of voice to go`,
    cancelPlaceBtn: 'Cancel',
    placeUnsettled: 'The level changed while measuring, so it was not recorded. Stay seated and measure again.',
    placeDifferentSound: 'A different sound from the reference (applause, music) was measured, so it was not recorded. Measure again during speech.',
    placesHint:
      'Move to a seat, sit down, then press “Measure this place”: the next 10 s of voice is compared with the ' +
      'reference place. Measure the seats nearest to and farthest from the speakers, and the side seats, to see ' +
      'how the level varies across the audience. It is a difference within one device, so it holds even without ' +
      'knowing the microphone sensitivity.',
    placeName:      (n) => `Place ${n}`,
    referencePlace: 'Reference place',
    removePlace:    (n) => `Remove place ${n}`,
    placesSpread:   (db, band) => `Loudest versus quietest place: ${db} dB (±${band} dB)`,
    placesSpreadWithin: (band) => `All recorded places are within the error (±${band} dB).`,
    relativeNote:
      'Values are relative. The microphone is not calibrated, so these are not dB(A).',
    errorFailed:    (msg) => `Could not start measuring: ${msg}`,
  },
};
