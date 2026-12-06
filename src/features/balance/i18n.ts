import type { Lang } from '../../shell/i18n.ts';
import { MONITOR, type MonitorText } from '../common-text.ts';

/** 共通の9個（停止・再開・止まった・マイク名・失敗）は MonitorText が持つ */
export type BalanceText = MonitorText & {
  name: string;
  summary: string;
  /** 何をする（しない）機能かの説明。開始前の画面に出す */
  note: string;
  startBtn: string;
  monitoring: string;

  step1: string;
  step1Hint: string;
  referenceBtn: string;
  referenceAgainBtn: string;
  step2: string;
  step2Hint: string;
  seatBtn: string;
  seatAgainBtn: string;
  cancelBtn: string;
  /** 取り込みの残り（声の秒数）。誰も喋っていない間は減らない */
  capturing: (sec: number) => string;
  speaking: string;
  waitingVoice: string;
  referenceDone: string;

  diffLabel: string;
  diffNoReference: string;
  /** 判定に使わないバンドの断り */
  notCalledNote: string;
  bandName: (band: string) => string;
  /** 帯域ごとの呼び名（低音・中音など）。band は 125, 250, ... の文字列 */
  region: Record<string, string>;
  /** 客席で強い／弱い。region は上の呼び名、db は符号付きの数値文字列 */
  stronger: (band: string, region: string, db: string) => string;
  weaker: (band: string, region: string, db: string) => string;
  cutHint: (band: string) => string;
  boostHint: (band: string) => string;
  withinRange: (db: string) => string;
  sameTalkerNote: string;

  standardLabel: string;
  standardNote: string;
  standardStronger: (band: string, region: string, db: string) => string;
  standardWeaker: (band: string, region: string, db: string) => string;
  standardWithin: (db: string) => string;

  passiveNote: string;
  aboutLabel: string;
};

export const T: Record<Lang, BalanceText> = {
  ja: {
    ...MONITOR.ja,
    name:    'バランスチェック',
    summary: '客席で聞こえる声の高音・低音の偏りを、ステージ近くと比べて測る。',
    note:
      '会場で鳴っている声を、ステージ近く（スピーカーの前）と客席の2か所で30秒ずつ聞き、' +
      'オクターブごとの声のバランスの違いを出します。客席で低音がこもる、高音が届かない、' +
      'といった偏りを「250帯が +5 dB」のように EQ の操作に直せる形で示します。\n' +
      '同じ端末で2か所を比べるので、スマホのマイクの癖は打ち消し合います。' +
      '標準的な話し声の形との比較も参考として出します。\n' +
      'このツール自身は音を出しません。',
    startBtn:  '測定を開始',
    resumeBtn: '測定を再開',
    stalledBody:
      '端末の画面が消えると、ブラウザがマイクの取り込みを止めます。' +
      '取り込み中だった分は捨てました。\n' +
      '「測定を再開」を押すと、また聞き始めます。取った基準は残っています。',
    monitoring: '測定中',

    step1: '1. ステージ近くで基準を取る',
    step1Hint: 'スピーカーの前（話し手の近く）で、話している間に押してください。声30秒ぶん聞きます。',
    referenceBtn: '基準を取る',
    referenceAgainBtn: '基準を取り直す',
    step2: '2. 客席で測る',
    step2Hint: '聞いてほしい席に移ってから押してください。席を変えて何度でも測れます。',
    seatBtn: 'ここで測る',
    seatAgainBtn: 'この席で測り直す',
    cancelBtn: 'やめる',
    capturing: (sec) => `声 あと ${Math.ceil(sec)} 秒（話していない間は減りません）`,
    speaking: '声を拾っています',
    waitingVoice: '声を待っています',
    referenceDone: '基準を取りました。',

    diffLabel: '客席とステージ近くの違い（形だけ。全体の大きさの差は除いています）',
    diffNoReference: '基準を取ると、ここに客席との違いが出ます。',
    notCalledNote:
      '125帯と8k帯は話し方やマイクとの距離で動きやすいので、棒は出しますが判定には使いません。',
    bandName: (band) => `${band}帯`,
    region: {
      '125': '低音', '250': '低音', '500': '中低音', '1k': '中音', '2k': '中高音', '4k': '高音', '8k': '高音',
    },
    stronger: (band, region, db) => `${band}帯が ${db} dB：客席では${region}が強い`,
    weaker: (band, region, db) => `${band}帯が ${db} dB：客席では${region}が弱い`,
    cutHint: (band) => `${band}帯を下げると基準に近づきます`,
    boostHint: (band) => `${band}帯を上げると基準に近づきます（上げすぎるとハウリングしやすくなります）`,
    withinRange: (db) => `250〜4k帯の違いはすべて ±${db} dB 以内です。`,
    sameTalkerNote:
      '基準と客席は、同じ話し手が同じ調子で話している間に測ってください。' +
      '話し手が替わると、声質の違いがそのまま「違い」として出ます。',

    standardLabel: '標準的な話し声の形との違い（参考）',
    standardNote:
      '直近に測った場所の声を、会話音声の平均スペクトル（Moore ほか 2008）と比べています。' +
      'スマホのマイクの癖と話し手の声質がそのまま混ざるので、大きく外れたときだけ読んでください。',
    standardStronger: (band, region, db) => `${band}帯が ${db} dB：標準より${region}が強い`,
    standardWeaker: (band, region, db) => `${band}帯が ${db} dB：標準より${region}が弱い`,
    standardWithin: (db) => `250〜4k帯は標準の形から ±${db} dB 以内です。`,

    passiveNote: 'このツールは音を出しません。聞いているだけです。',
    aboutLabel: 'この数字について',
    errorFailed: (msg) => `測定を開始できませんでした: ${msg}`,
  },

  en: {
    ...MONITOR.en,
    name:    'Balance Check',
    summary: 'Compare the bass and treble of the voice at a seat with the stage.',
    note:
      'It listens to the voice playing in the room for 30 seconds near the stage (in front of the speakers) ' +
      'and 30 seconds at a seat, and shows how the balance differs octave by octave. Boomy bass or missing ' +
      'treble at the seats is reported in a form you can turn into an EQ move, such as "250 band +5 dB".\n' +
      'Both places are measured with the same device, so the quirks of the phone microphone cancel out. ' +
      'A comparison with the shape of typical speech is shown as a reference.\n' +
      'It never plays sound itself.',
    startBtn:  'Start measuring',
    resumeBtn: 'Resume measuring',
    stalledBody:
      'When the screen turns off, the browser stops capturing from the microphone. ' +
      'Anything being captured was discarded.\n' +
      'Press "Resume measuring" to start again. The reference you took is kept.',
    monitoring: 'Measuring',

    step1: '1. Take the reference near the stage',
    step1Hint: 'Stand in front of the speakers (near the talker) and press while someone is talking. It listens to 30 s of voice.',
    referenceBtn: 'Take reference',
    referenceAgainBtn: 'Retake reference',
    step2: '2. Measure at a seat',
    step2Hint: 'Move to the seat you care about, then press. You can measure as many seats as you like.',
    seatBtn: 'Measure here',
    seatAgainBtn: 'Measure this seat again',
    cancelBtn: 'Cancel',
    capturing: (sec) => `${Math.ceil(sec)} s of voice to go (does not count down while nobody talks)`,
    speaking: 'Hearing voice',
    waitingVoice: 'Waiting for voice',
    referenceDone: 'Reference taken.',

    diffLabel: 'Seat versus stage (shape only; the overall level difference is removed)',
    diffNoReference: 'Take a reference and the difference at the seat appears here.',
    notCalledNote:
      'The 125 and 8k bands move with how the talker speaks and holds the mic, so they are shown but not judged.',
    bandName: (band) => `${band} band`,
    region: {
      '125': 'bass', '250': 'bass', '500': 'low mids', '1k': 'mids', '2k': 'upper mids', '4k': 'treble', '8k': 'treble',
    },
    stronger: (band, region, db) => `${band} band ${db} dB: more ${region} at the seat`,
    weaker: (band, region, db) => `${band} band ${db} dB: less ${region} at the seat`,
    cutHint: (band) => `Cutting the ${band} band brings it closer to the reference`,
    boostHint: (band) => `Boosting the ${band} band brings it closer to the reference (too much invites feedback)`,
    withinRange: (db) => `Every band from 250 to 4k is within ±${db} dB.`,
    sameTalkerNote:
      'Measure the reference and the seat while the same talker is speaking in the same way. ' +
      'If the talker changes, the difference in voice shows up as a "difference".',

    standardLabel: 'Versus the shape of typical speech (reference)',
    standardNote:
      'The latest measurement compared with the average spectrum of conversational speech (Moore et al. 2008). ' +
      'The phone microphone and the talker’s voice are mixed in, so read it only when it is far off.',
    standardStronger: (band, region, db) => `${band} band ${db} dB: more ${region} than typical speech`,
    standardWeaker: (band, region, db) => `${band} band ${db} dB: less ${region} than typical speech`,
    standardWithin: (db) => `The 250–4k bands are within ±${db} dB of the typical shape.`,

    passiveNote: 'This tool never plays sound. It only listens.',
    aboutLabel: 'About these numbers',
    errorFailed: (msg) => `Could not start measuring: ${msg}`,
  },
};
