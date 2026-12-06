import type { Lang } from '../../shell/i18n.ts';
import { MONITOR, type MonitorText } from '../common-text.ts';
import type { ReverbRating, RoomSize, SnrRating } from './room.ts';

/** 共通の9個（停止・再開・止まった・マイク名・失敗）は MonitorText が持つ */
export type RoomText = MonitorText & {
  name: string;
  summary: string;
  /** 何をする（しない）機能かの説明。開始前の画面に出す */
  note: string;
  startBtn: string;
  monitoring: string;
  /** 窓が埋まるまでの断り。それまでの値は参考値 */
  filling: (sec: number) => string;

  reverbLabel: string;
  seconds: (sec: number) => string;
  reverbRating: Record<ReverbRating, string>;
  /** 減衰を拾えず、値が出ていない */
  reverbUnmeasured: string;
  /** 値が出ていない欄の短い断り（長い説明は「この数字について」へ） */
  notYet: string;
  /** 参考値の短い断り */
  tentativeShort: string;
  aboutLabel: string;
  /** 値は出ているが根拠が薄い（減衰の件数・落差が足りない） */
  reverbTentative: string;
  /** 目安の残響時間と、その出典 */
  reverbTarget: (sec: string, size: string) => string;
  sizeLabel: string;
  sizes: Record<RoomSize, string>;

  snrLabel: string;
  snrRating: Record<SnrRating, string>;
  snrUnmeasured: string;
  /** SNR が何を指しているか。マイク側（音質チェック）の SNR と同じ数字の、会場側の読み方 */
  snrNote: string;

  /** 帯域ごとの SNR（#16 の D） */
  bandSnrLabel: string;
  bandSnrNote: string;
  /** 境界未満の帯域。band は 125, 1k … の表記、db は数値 */
  bandSnrLow: (band: string, db: string) => string;
  /** 帯域ごとの、ありそうな騒音源 */
  bandSnrSource: (centerHz: number) => string;
  bandSnrAllOk: (db: string) => string;
  /** 声と暗騒音を分けられなかった帯域 */
  bandSnrUnknown: string;

  adviceLabel: string;
  adviceReverb: string[];
  adviceNoise: string[];
  adviceNone: string;

  /** 何を測っているかの断り。客席で、話している間に測る */
  howToNote: string;
  passiveNote: string;
};

export const T: Record<Lang, RoomText> = {
  ja: {
    ...MONITOR.ja,
    name:    'ルームチェック',
    summary: '会場の響きの長さと、騒音に対する声の大きさを測る。',
    note:
      '会場で鳴っている声（PA）を客席で聞き続け、部屋の残響時間と、声と暗騒音の比（SNR）を出します。' +
      '響きが長すぎると言葉が前の言葉の響きに埋もれ、騒音が大きいと声がかき消されます。' +
      'どちらもフェーダーでは直らない、部屋と鳴らし方の問題です。\n' +
      '直近60秒の声から推定します。話している間に、客席で測ってください。\n' +
      'このツール自身は音を出しません。',
    startBtn:  '測定を開始',
    resumeBtn: '測定を再開',
    stalledBody:
      '端末の画面が消えると、ブラウザがマイクの取り込みを止めます。' +
      '聞いていないのに値を出し続けるより、止まったことをお伝えします。\n' +
      '「測定を再開」を押すと、また聞き始めます。',
    monitoring: '測定中（直近60秒）',
    filling: (sec) => `あと ${Math.ceil(sec)} 秒聞くと確定します。それまでの値は参考値です。`,

    reverbLabel: '残響時間（RT60）',
    seconds: (sec) => `${sec.toFixed(1)}`,
    reverbRating: {
      'ok':       '目安どおり',
      'long':     '響きが長め',
      'too-long': '響きすぎ',
    },
    notYet: 'まだ測れていません',
    tentativeShort: '参考値（根拠が足りません）',
    aboutLabel: 'この数字について',
    reverbUnmeasured:
      'まだ測れていません。声が途切れたあとの響きの減り方から測るので、' +
      '話の区切りがいくつか必要です。',
    reverbTentative:
      '参考値。響きが減りきる前に次の声が始まることが多く、根拠が足りません。',
    reverbTarget: (sec, size) => `目安 ${sec} 秒（${size}・在室時、DIN 18041）`,
    sizeLabel: '会場の広さ',
    sizes: {
      small:  '会議室・教室',
      medium: '講義室・小ホール',
      large:  'ホール',
    },

    snrLabel: '声と暗騒音の比（SNR）',
    snrRating: {
      good:   '良好',
      usable: '使える',
      poor:   '騒音が大きい',
    },
    snrUnmeasured: 'まだ測れていません。声と、声の途切れが両方要ります。',
    snrNote:
      '客席で聞こえる声と、声の途切れに残る音（空調・ざわめき・機材のノイズ）の比。' +
      '音質チェックの SNR と同じ測り方で、こちらは会場の騒音として読みます。',

    bandSnrLabel: '帯域ごとの声と暗騒音の比',
    bandSnrNote:
      '全体の SNR が良くても、空調の低い唸りが低音だけを覆っている、ということがあります。' +
      '同じ帯域の声と暗騒音を同じマイクで比べているので、スマホのマイクが低音を拾いにくくても比は変わりません。' +
      '15 dB を下回る帯域では、声の一部が騒音に覆われ始めます（ANSI S3.5 の帯域ごとの考え方）。' +
      '「分けられない」は、その帯域で声と途切れの音の大きさに差が無い（騒音が声と同じくらい大きいか、声が途切れない）ときです。',
    bandSnrLow: (band, db) => `${band}帯で暗騒音が声に近い（${db} dB）`,
    bandSnrSource: (hz) =>
      hz <= 250 ? '空調・換気・プロジェクターなど、低い音の騒音源を探してください'
      : hz <= 1000 ? 'ざわめき・隣の部屋から漏れてくる声や音を探してください'
      : 'ファンの風切り・機材のシャー音など、高い音の騒音源を探してください',
    bandSnrAllOk: (db) => `どの帯域も声が暗騒音より ${db} dB 以上大きく出ています。`,
    bandSnrUnknown: '分けられない',

    adviceLabel: 'できること',
    adviceReverb: [
      'スピーカーを客席に向け、壁や天井に音を当てない',
      '音量を上げすぎない（響きも一緒に大きくなる）',
      '話し手に、ゆっくり区切って話してもらう',
      'カーテンを閉める。客が入ると響きは短くなる',
    ],
    adviceNoise: [
      '空調・換気・プロジェクターなど、止められる騒音源を止める',
      '騒音源の近くの席を避ける',
      'PAの音量を上げる（ハウリングに注意）',
    ],
    adviceNone: '響きも騒音も、話し声を届けるうえで問題のない範囲です。',

    howToNote:
      '測っているのは、いま会場で鳴っている声です。音楽・拍手の間の値は当てになりません。' +
      '空席の会場は満席より響きが長く出ます。',
    passiveNote: 'このツールは音を出しません。聞いているだけです。',

    errorFailed: (msg) => `測定を開始できませんでした: ${msg}`,
  },

  en: {
    ...MONITOR.en,
    name:    'Room Check',
    summary: 'How long the room rings, and how loud the voice is over the noise.',
    note:
      'It listens to the voice playing in the room (the PA) from the audience seats and reports ' +
      'the reverberation time and the voice-to-background-noise ratio (SNR). ' +
      'If the room rings too long, words drown in the tail of the previous ones; if the noise is ' +
      'loud, the voice is masked. Neither is fixed with a fader — they are about the room and how ' +
      'it is fed.\n' +
      'It estimates from the last 60 seconds of voice. Measure from the seats while someone is talking.\n' +
      'It never plays sound itself.',
    startBtn:  'Start measuring',
    resumeBtn: 'Resume measuring',
    stalledBody:
      'When the screen turns off, the browser stops capturing from the microphone. ' +
      'Rather than keep showing numbers while not listening, we tell you it stopped.\n' +
      'Press "Resume measuring" to start again.',
    monitoring: 'Measuring (last 60 s)',
    filling: (sec) => `${Math.ceil(sec)} s more to settle. Until then the values are provisional.`,

    reverbLabel: 'Reverberation time (RT60)',
    seconds: (sec) => `${sec.toFixed(1)}`,
    reverbRating: {
      'ok':       'Within the guide',
      'long':     'Rings long',
      'too-long': 'Rings too long',
    },
    notYet: 'Not measured yet',
    tentativeShort: 'Provisional (thin evidence)',
    aboutLabel: 'About these numbers',
    reverbUnmeasured:
      'Not measured yet. It is read from how the sound dies away after the voice stops, ' +
      'so it needs a few pauses in the talk.',
    reverbTentative:
      'Provisional. The next phrase often starts before the sound has died away, so the evidence is thin.',
    reverbTarget: (sec, size) => `Guide ${sec} s (${size}, occupied, DIN 18041)`,
    sizeLabel: 'Room size',
    sizes: {
      small:  'Meeting room / classroom',
      medium: 'Lecture room / small hall',
      large:  'Hall',
    },

    snrLabel: 'Voice to background noise (SNR)',
    snrRating: {
      good:   'Good',
      usable: 'Usable',
      poor:   'Too noisy',
    },
    snrUnmeasured: 'Not measured yet. It needs both voice and pauses.',
    snrNote:
      'The voice heard at the seat against what is left in the pauses (HVAC, audience, equipment hiss). ' +
      'Measured the same way as the SNR in Audio Quality Check; here it is read as room noise.',

    bandSnrLabel: 'Voice to background noise by band',
    bandSnrNote:
      'Even with a good overall SNR, the low hum of HVAC can cover just the bass. ' +
      'Voice and noise are compared in the same band with the same microphone, so a phone mic that is weak in the ' +
      'bass does not change the ratio. Below 15 dB, part of the voice in that band starts to be masked (the band ' +
      'approach of ANSI S3.5). "n/a" means the band shows no difference between voice and pauses (the noise is ' +
      'about as loud as the voice, or the voice never pauses).',
    bandSnrLow: (band, db) => `Background noise is close to the voice in the ${band} band (${db} dB)`,
    bandSnrSource: (hz) =>
      hz <= 250 ? 'Look for low-pitched sources: HVAC, ventilation, projector fans'
      : hz <= 1000 ? 'Look for audience chatter or sound leaking in from next door'
      : 'Look for high-pitched sources: fan whoosh, equipment hiss',
    bandSnrAllOk: (db) => `In every band the voice is at least ${db} dB above the background noise.`,
    bandSnrUnknown: 'n/a',

    adviceLabel: 'What you can do',
    adviceReverb: [
      'Aim the speakers at the audience, not at walls or the ceiling',
      'Do not push the level (the reverb gets louder with it)',
      'Ask the talker to speak slowly, with clear pauses',
      'Close the curtains; the room rings shorter once people are in',
    ],
    adviceNoise: [
      'Switch off noise you can: HVAC, ventilation, projector fans',
      'Keep away from seats near the noise sources',
      'Raise the PA level (watch for feedback)',
    ],
    adviceNone: 'Neither the reverb nor the noise gets in the way of speech.',

    howToNote:
      'What is measured is the voice playing in the room right now. Values during music or applause ' +
      'are not reliable. An empty room rings longer than a full one.',
    passiveNote: 'This tool never plays sound. It only listens.',

    errorFailed: (msg) => `Could not start measuring: ${msg}`,
  },
};
