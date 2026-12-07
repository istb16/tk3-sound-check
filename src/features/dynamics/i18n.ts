import type { Lang } from '../../shell/i18n.ts';
import { MONITOR, type MonitorText } from '../common-text.ts';

/** 共通の9個（停止・再開・止まった・マイク名・失敗）は MonitorText が持つ */
export type DynamicsText = MonitorText & {
  name: string;
  summary: string;
  /** 何をする（しない）機能かの説明。開始前の画面に出す */
  note: string;
  startBtn: string;
  monitoring: string;

  /** いまの区間の見出し */
  currentSection: (n: number) => string;
  /** 数値が出るまでの残り（声の秒数） */
  needMore: (sec: number) => string;
  speaking: string;
  waitingVoice: string;

  lraLabel: string;
  lraHint: string;
  swellLabel: string;
  swellHint: string;
  peakLabel: string;
  peakValue: (db: string) => string;
  peakHint: string;
  thresholdLabel: string;
  /** 上側の割合（%）と、ふだんの声から何 dB 上か */
  thresholdLine: (share: number, db: string) => string;
  thresholdHint: string;
  histLabel: string;

  splitBtn: string;
  splitHint: string;
  resetBtn: string;

  sectionsLabel: string;
  sectionName: (n: number) => string;
  colLevel: string;
  colLra: string;
  colSwell: string;
  /** 区間1との差。数値が出ていない区間 */
  notReady: string;
  /** 区間の間の大きさの差 */
  levelSpread: (db: string, hi: number, lo: number) => string;
  levelWithin: (db: string) => string;
  /** 直前の区間との山の高さの比較 */
  swellLower: (n: number, prev: number, db: string) => string;
  swellHigher: (n: number, prev: number, db: string) => string;
  swellSame: (n: number, prev: number, db: string, limit: string) => string;
  lraNote: (limit: string) => string;

  roomNote: string;
  passiveNote: string;
  aboutLabel: string;
  speakerHint: string;
  speakerHintNote: string;
  speakerSplitBtn: string;
  speakerDismissBtn: string;
  speakerAbout: string;
};

export const T: Record<Lang, DynamicsText> = {
  ja: {
    ...MONITOR.ja,
    name:    'ダイナミクスチェック',
    summary: '声の大きさのばらつきを測り、コンプレッサーの掛け方を決める材料を出す。',
    note:
      '会場で鳴っている声を聞き続け、話者ごとの大きさの差、1人の中の揺れ、声の山の高さ、' +
      'ピークの出方を出します。コンプレッサーを掛けるか、どこから掛けるかを自分で決めるための材料です。' +
      '「区切る」を押すと区間が分かれるので、話者ごとや、コンプを入れる前と後で比べられます。\n' +
      'マイクの感度が分からないので、出すのは差と幅だけです（LUFS の値そのものは出しません）。\n' +
      'このツール自身は音を出しません。',
    startBtn:  '測定を開始',
    resumeBtn: '測定を再開',
    stalledBody:
      '端末の画面が消えると、ブラウザがマイクの取り込みを止めます。\n' +
      '「測定を再開」を押すと、また聞き始めます。それまでの区間は残っています。',
    monitoring: '測定中',

    currentSection: (n) => `区間${n}（いま測っている区間）`,
    needMore: (sec) => `数値が出るまで 声 あと ${Math.ceil(sec)} 秒（話していない間は減りません）`,
    speaking: '声を拾っています',
    waitingVoice: '声を待っています',

    lraLabel: '文ごとの揺れ（LRA）',
    lraHint: '3秒ごとの大きさが、文によってどれだけ違うか（EBU Tech 3342）。大きいほど、ゆっくり効く設定（レベラー・長いリリース）や手でのフェーダー操作が要ります。',
    swellLabel: '声の山の高さ',
    swellHint: '語や音節の単位で、ふだんの声から山がどれだけ飛び出すか。コンプが抑えるのはこの山です。前後で比べると効き具合が分かります。',
    peakLabel: 'ピーク',
    peakValue: (db) => `ふだんの声より +${db} dB`,
    peakHint: '瞬間の山（破裂音など）がどれだけ上に出るか。リミッターや卓の余裕（ヘッドルーム）を決める材料です。',
    thresholdLabel: '閾値の目安',
    thresholdLine: (share, db) => `ふだんの声 +${db} dB 付近から掛けると、上位 ${share}% の時間に掛かる`,
    thresholdHint:
      '卓に読み替えるときは、話者がふだんの調子で話している間にチャンネルのメーターを読み、' +
      'そこに上の dB を足したところを閾値の出発点にします（メーターが dB 目盛りの場合）。' +
      'ピークメーターと平均に近いメーターでは読みが数 dB 違うので、目安として使ってください。',
    histLabel: '大きさの分布（ふだんの声を 0 として）',

    splitBtn: '区切って次の区間へ',
    splitHint: '話者が替わったとき、コンプを入れた・設定を変えたときに押してください。',
    resetBtn: '区間をすべて消す',

    sectionsLabel: '区間ごとの比較',
    sectionName: (n) => `区間${n}`,
    colLevel: '大きさ（区間1との差）',
    colLra: '揺れ',
    colSwell: '山',
    notReady: '声が足りません',
    levelSpread: (db, hi, lo) => `いちばん大きい区間${hi}と小さい区間${lo}の差は ${db} LU です。話者ごとの差なら、コンプか話者ごとのゲインで揃える材料になります。`,
    levelWithin: (db) => `区間の間の大きさの差は ±${db} LU 未満です（同じ話者でも内容でこのくらい動きます）。`,
    swellLower: (n, prev, db) => `区間${n}は区間${prev}より声の山が ${db} LU 低くなっています（コンプが効いているなら、その分です）。`,
    swellHigher: (n, prev, db) => `区間${n}は区間${prev}より声の山が ${db} LU 高くなっています。`,
    swellSame: (n, prev, db, limit) => `区間${n}と区間${prev}の山の高さの差は ${db} LU で、見分けられる差（${limit} LU）未満です。`,
    lraNote: (limit) => `文ごとの揺れ（LRA）は、同じ話者でも内容で最大 3.5 LU 動くので、${limit} LU 以上違うときだけ読んでください。コンプの前後の比較には「山」を使います。`,

    roomNote:
      '客席で拾った音には残響と暗騒音が混ざります。合成した響くホール（残響1.6秒・SNR 15dB）でも、' +
      '区間の差・揺れ・山の高さは ±1 LU 以内で読めました。ピークと閾値の目安は 1 dB ほど低く出ます。',
    passiveNote: 'このツールは音を出しません。聞いているだけです。',
    aboutLabel: 'この数字について',
    speakerHint: '話者が替わったようです',
    speakerHintNote: '替わったところまで戻って区切れます。違っていれば閉じてください。',
    speakerSplitBtn: '替わったところで区切る',
    speakerDismissBtn: '閉じる',
    speakerAbout: '「話者が替わったようです」は声色の変化で出します。気づくのは替わってから十数秒後で、声の似た人どうしの交代は3割ほど見落とします。同じ人でも、マイクとの距離やEQを大きく変えると出ることがあります。自動では区切りません。',
    errorFailed: (msg) => `測定を開始できませんでした: ${msg}`,
  },

  en: {
    ...MONITOR.en,
    name:    'Dynamics Check',
    summary: 'Measure how much the voice level varies, as material for setting a compressor.',
    note:
      'It keeps listening to the voice in the room and shows the level difference between talkers, how much ' +
      'one talker varies, how high the peaks of the voice rise, and how far transient peaks go. It is material for ' +
      'deciding yourself whether to compress and from where. Press “Split” to start a new section, so you can ' +
      'compare talkers, or before and after compression.\n' +
      'The microphone sensitivity is unknown, so only differences and ranges are shown (never LUFS values).\n' +
      'It never plays sound itself.',
    startBtn:  'Start measuring',
    resumeBtn: 'Resume measuring',
    stalledBody:
      'When the screen turns off, the browser stops capturing from the microphone.\n' +
      'Press "Resume measuring" to start again. The sections so far are kept.',
    monitoring: 'Measuring',

    currentSection: (n) => `Section ${n} (being measured)`,
    needMore: (sec) => `${Math.ceil(sec)} s of voice before numbers appear (does not count down while nobody talks)`,
    speaking: 'Hearing voice',
    waitingVoice: 'Waiting for voice',

    lraLabel: 'Sentence-to-sentence range (LRA)',
    lraHint: 'How much the 3 s level differs from sentence to sentence (EBU Tech 3342). The larger it is, the more you need slow action (a leveler, long release) or riding the fader.',
    swellLabel: 'Height of the voice peaks',
    swellHint: 'How far words and syllables rise above the usual voice. This is what a compressor holds down; compare before and after to see how much it acts.',
    peakLabel: 'Peak',
    peakValue: (db) => `+${db} dB above the usual voice`,
    peakHint: 'How far instant peaks (plosives) go. Material for a limiter and for the headroom on the desk.',
    thresholdLabel: 'Threshold guide',
    thresholdLine: (share, db) => `From about +${db} dB above the usual voice, it acts ${share}% of the time`,
    thresholdHint:
      'To carry it to the desk, read the channel meter while the talker speaks normally, and start the threshold ' +
      'at that reading plus the dB above (with a dB-scaled meter). Peak and average-like meters differ by a few dB, ' +
      'so treat it as a starting point.',
    histLabel: 'Level distribution (usual voice = 0)',

    splitBtn: 'Split to a new section',
    splitHint: 'Press when the talker changes, or when you insert or change the compressor.',
    resetBtn: 'Clear all sections',

    sectionsLabel: 'Sections compared',
    sectionName: (n) => `Section ${n}`,
    colLevel: 'Level (vs section 1)',
    colLra: 'Range',
    colSwell: 'Peaks',
    notReady: 'Not enough voice',
    levelSpread: (db, hi, lo) => `The loudest section ${hi} and the quietest section ${lo} differ by ${db} LU. If they are different talkers, a compressor or per-talker gain can even them out.`,
    levelWithin: (db) => `The sections differ by less than ±${db} LU (the same talker moves this much with content).`,
    swellLower: (n, prev, db) => `Section ${n} has voice peaks ${db} LU lower than section ${prev} (that much, if the compressor is acting).`,
    swellHigher: (n, prev, db) => `Section ${n} has voice peaks ${db} LU higher than section ${prev}.`,
    swellSame: (n, prev, db, limit) => `Sections ${n} and ${prev} differ in peak height by ${db} LU, below what can be told apart (${limit} LU).`,
    lraNote: (limit) => `The LRA moves by up to 3.5 LU with content even for the same talker, so read it only when sections differ by ${limit} LU or more. Use “Peaks” to compare before and after compression.`,

    roomNote:
      'Sound picked up at a seat includes reverberation and background noise. Even in a simulated reverberant hall ' +
      '(1.6 s, SNR 15 dB), section differences, range and peak height read within ±1 LU. The peak and the threshold ' +
      'guide read about 1 dB low.',
    passiveNote: 'This tool never plays sound. It only listens.',
    aboutLabel: 'About these numbers',
    speakerHint: 'The speaker seems to have changed',
    speakerHintNote: 'You can split back at the point where it changed. Close this if it is wrong.',
    speakerSplitBtn: 'Split where it changed',
    speakerDismissBtn: 'Close',
    speakerAbout: '"The speaker seems to have changed" comes from a change in voice colour. It appears about ten to fifteen seconds after the change, and misses about three in ten changes between similar voices. It can also appear for the same person if the mic distance or EQ changes a lot. It never splits on its own.',
    errorFailed: (msg) => `Could not start measuring: ${msg}`,
  },
};
