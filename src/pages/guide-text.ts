/**
 * 使い方の例のページの文言。機能ごとの節は registry の id と同じキーで引く
 * （機能ページの下の「使い方の例」リンクが `/guide#<id>` で飛んでくる）。
 */

import type { Lang } from '../shell/i18n.ts';

export interface GuideStep { tool: string; text: string; }
export interface GuideScenario { title: string; lead: string; steps: GuideStep[]; }
export interface GuideFeature {
  /** こんなときに */
  when: string[];
  /** 手順 */
  steps: string[];
  /** 読み方 */
  read: string[];
  /** できないこと */
  cannot: string[];
}

export interface GuideText {
  title: string;
  lead: string;
  scenariosLabel: string;
  scenarios: GuideScenario[];
  featuresLabel: string;
  whenLabel: string;
  stepsLabel: string;
  readLabel: string;
  cannotLabel: string;
  openTool: string;
  features: Record<string, GuideFeature>;
  /** 機能ページの下に置くリンク */
  linkFromTool: string;
}

export const GUIDE: Record<Lang, GuideText> = {
  ja: {
    title: '使い方の例',
    lead:
      'スマホ1台で、会場の音を整える流れの例です。どの道具も音を出さず、会場で鳴っている声を聞くだけで測ります。' +
      '数字は同じ端末で測った「差」と「幅」なので、マイクの感度が分からなくても比べられます。',
    scenariosLabel: '場面ごとの流れ',
    scenarios: [
      {
        title: '講演会・ホールの準備（開場前のリハーサル）',
        lead: '話し手かスタッフに、本番と同じマイクで本番と同じ調子で話してもらいながら進めます。',
        steps: [
          { tool: 'room', text: '客席の真ん中あたりで1分ほど聞き、響きの長さと騒音を確かめる。帯域ごとの SNR で、空調の低い唸りなどがどの帯域を覆っているかも分かる。騒音源を止められるならここで止める' },
          { tool: 'balance', text: 'スピーカーの前で基準を取り、聞いてほしい席（後ろ・端・バルコニー下）で測る。「250帯が +5 dB」のように出た帯域を EQ で直す' },
          { tool: 'volume', text: 'ステージ近くで基準を取り、席を移りながら「この場所を測る」。いちばん大きい席と小さい席の差が大きければ、スピーカーの向きやディレイの要否を考える' },
          { tool: 'howling', text: '音量を上げていく途中で鳴いたら、画面に残った周波数（例: 3.2 kHz）を EQ で少し削る。何回も同じ周波数が出るならそこが弱点' },
        ],
      },
      {
        title: '本番中',
        lead: 'スマホを卓の近くか客席に置いたまま、必要な道具だけ開きます。',
        steps: [
          { tool: 'volume', text: '基準を取らなくても、声の大きさの推移（直近60秒）で「さっきより上がった・下がった」が読める。フェーダーを動かしたら基準との差で量を確かめる' },
          { tool: 'dynamics', text: '話し手が替わるごとに「区切る」。区間の差が大きければ、話者ごとのゲインかコンプで揃える。コンプを入れたらもう一度区切って、声の山が低くなったかを見る' },
          { tool: 'howling', text: '鳴いた後に開けば、次に鳴いたときの周波数を捕まえる。鳴き終わっても周波数は画面に残る' },
        ],
      },
      {
        title: 'オンライン会議・録音のマイクを選ぶ',
        lead: '会場ではなく、マイクそのものと置き方を確かめる場面です。',
        steps: [
          { tool: 'quality', text: 'いつもの席・いつもの声で10秒録る（または録音ファイルを入れる）。騒音・帯域・音量・音割れの4つで採点し、いちばん低い項目から直し方を出す' },
          { tool: 'quality', text: 'マイクの位置や機材を変えて録り直し、点数と項目を比べる。部屋の響きはここでは採点しない（ルームチェックの担当）' },
        ],
      },
    ],
    featuresLabel: '道具ごとの使い方',
    whenLabel: 'こんなときに',
    stepsLabel: '手順',
    readLabel: '読み方',
    cannotLabel: 'できないこと',
    openTool: 'この道具を開く',
    linkFromTool: '使い方の例を見る',
    features: {
      quality: {
        when: ['会議や配信に使うマイクで、ちゃんと録れているか知りたい', '2つのマイクや置き方を比べたい'],
        steps: ['「マイクで録音」を押し、10秒いつも通り話す（ファイルをドロップしてもよい）', '採点と、いちばん低い項目の直し方を読む'],
        read: ['総合点より「どの項目が足を引っ張っているか」を見る', '加工（ノイズ除去など）の痕跡があると、環境の評価には使えないと断る'],
        cannot: ['部屋の響きの採点（ルームチェックで測る）', '絶対的な音の大きさ（dB SPL）'],
      },
      volume: {
        when: ['フェーダーをどれだけ動かしたか数字で知りたい', '客席の場所ごとの音量の差を知りたい', '開いてすぐ、いま大きくなっているか揺れているだけかを知りたい'],
        steps: ['開くとすぐ測り始める。推移の線は基準なしで読める', '話している間に「基準を計測する」を押す（そこから声10秒ぶんが基準）', '操作したら基準との差を読む。席を移ったら「この場所を測る」'],
        read: ['誤差幅の中は「変化なし」。話し声は文ごとに揺れるので ±2 dB 前後は揺れのうち', '「収束中」の間は数字がまだ動く。下げた操作は上げた操作より出るのが遅い'],
        cannot: ['絶対音圧（dB A）', '話者が替わったときの差を、フェーダーの操作と区別すること'],
      },
      howling: {
        when: ['ハウリングが起きた後、どの周波数かを知りたい'],
        steps: ['開いたら聞き始めるので、そのまま置いておく', '鳴いたら画面の周波数とバンド名を読み、EQ でその帯域を削る'],
        read: ['「4k帯」はグライコのつまみ、「3.20 kHz」はパラメトリック EQ の数値', '同じ周波数が繰り返すなら、回数としてまとめて出る'],
        cannot: ['鳴く前の予兆（鳴きかけ）の判定', '0.3 秒より短い鳴き'],
      },
      room: {
        when: ['会場の響きが長すぎないか、騒音に声が負けていないかを知りたい'],
        steps: ['会場の広さを選ぶ（響きの目安が変わる）', '客席で、話している間に1分ほど聞く'],
        read: ['残響時間は目安（DIN 18041）と比べる。空席の会場は満席より響きが長い', '帯域ごとの SNR が 15 dB を下回る帯域は、声がその騒音に覆われ始めている'],
        cannot: ['音を出す測定（インパルス応答・STIPA）', '絶対音圧の騒音値（NC 値）'],
      },
      balance: {
        when: ['客席で低音がこもる・高音が届かない、を直したい'],
        steps: ['スピーカーの前で「基準を取る」（声30秒）', '聞いてほしい席で「ここで測る」'],
        read: ['250〜4k 帯で 3.5 dB 以上違う帯域だけを、EQ の操作として出す', '同じ話し手が話している間に測る。話し手が替わると声質の違いが「違い」に出る'],
        cannot: ['スマホのマイクの癖を消すこと（2か所の差で打ち消している）', '125 帯・8k 帯の判定'],
      },
      dynamics: {
        when: ['話し手ごとの大きさの差を揃えたい', 'コンプを掛けるか、どこから掛けるかを決めたい'],
        steps: ['話している間に聞き続ける（声60秒で数値が出る）', '話し手が替わったら・コンプを入れたら「区切る」。「話者が替わったようです」と出たら、押せば替わったところまで戻って区切れる', '区間どうしの差と、声の山の高さを比べる'],
        read: ['区間の差が 2 LU 以上なら、話者ごとのゲインかコンプで揃える材料', '閾値の目安は「ふだんの声 +X dB」。卓のメーターでふだんの声を読み、そこに足す'],
        cannot: ['ratio などの設定値を言い当てること', '話者の交代を漏れなく見つけること（声の似た人どうしは3割ほど見落とし、気づくのは十数秒後。自動では区切らない）'],
      },
    },
  },
  en: {
    title: 'How to use it',
    lead:
      'Example workflows for tuning the sound of a venue with one phone. None of the tools play sound; they measure ' +
      'by listening to the voice in the room. The numbers are differences and ranges measured on the same device, ' +
      'so they compare correctly without knowing the microphone sensitivity.',
    scenariosLabel: 'Workflows',
    scenarios: [
      {
        title: 'Preparing a lecture or a hall (rehearsal before doors open)',
        lead: 'Have the talker or a crew member speak into the show microphone, the way they will during the event.',
        steps: [
          { tool: 'room', text: 'Listen for about a minute in the middle of the audience to check the reverberation and the noise. The per-band SNR shows which bands, for example the low HVAC hum, cover the voice. Switch off what you can' },
          { tool: 'balance', text: 'Take the reference in front of the speakers, then measure at the seats you care about (back, sides, under the balcony). Fix the bands it reports, such as "250 band +5 dB", with the EQ' },
          { tool: 'volume', text: 'Take the reference near the stage, then press "Measure this place" seat by seat. A large spread between the loudest and quietest seats points at speaker aim or delays' },
          { tool: 'howling', text: 'If it rings while you bring the level up, cut the frequency left on screen (for example 3.2 kHz) a little with the EQ. A frequency that keeps coming back is the weak spot' },
        ],
      },
      {
        title: 'During the event',
        lead: 'Leave the phone near the desk or in the audience and open only what you need.',
        steps: [
          { tool: 'volume', text: 'Without a reference, the 60 s voice level trend tells you whether it went up or down. After a fader move, read the difference from the reference' },
          { tool: 'dynamics', text: 'Press "Split to a new section" each time the talker changes. A large difference between sections calls for per-talker gain or a compressor. Split again after inserting the compressor to see whether the peaks came down' },
          { tool: 'howling', text: 'Open it after a ring and it catches the frequency of the next one. The frequency stays on screen after the ring ends' },
        ],
      },
      {
        title: 'Choosing a microphone for online meetings or recording',
        lead: 'Here you check the microphone itself and where it sits, not the venue.',
        steps: [
          { tool: 'quality', text: 'Record 10 s from your usual seat with your usual voice (or drop in a file). It scores noise, bandwidth, level and clipping, and gives fixes starting from the lowest item' },
          { tool: 'quality', text: 'Move the microphone or change the gear, record again and compare. Room reverberation is not scored here (Room Check does that)' },
        ],
      },
    ],
    featuresLabel: 'Tool by tool',
    whenLabel: 'When',
    stepsLabel: 'Steps',
    readLabel: 'Reading it',
    cannotLabel: 'What it cannot do',
    openTool: 'Open this tool',
    linkFromTool: 'See how to use it',
    features: {
      quality: {
        when: ['You want to know whether your meeting or streaming microphone records properly', 'You want to compare two microphones or placements'],
        steps: ['Press "Record with mic" and speak normally for 10 s (or drop a file)', 'Read the score and the fix for the lowest item'],
        read: ['Look at which item holds the score down rather than at the total', 'If processing (noise suppression) is detected, it says the recording cannot rate the environment'],
        cannot: ['Rating room reverberation (Room Check measures it)', 'Absolute loudness (dB SPL)'],
      },
      volume: {
        when: ['You want a number for how far the fader moved', 'You want the level difference between seats', 'Right after opening, you want to know whether it got louder or is just swaying'],
        steps: ['It starts measuring when opened; the trend line reads without a reference', 'Press "Measure reference" while someone talks (the next 10 s of voice becomes the reference)', 'After a move, read the difference. After changing seats, press "Measure this place"'],
        read: ['Inside the error band it says "no change"; speech sways about ±2 dB from sentence to sentence', 'While "settling", the number still moves. Turning down shows up later than turning up'],
        cannot: ['Absolute level (dB A)', 'Telling a talker change apart from a fader move'],
      },
      howling: {
        when: ['After feedback rang, you want to know at which frequency'],
        steps: ['It starts listening when opened; just leave it running', 'When it rings, read the frequency and band and cut that band with the EQ'],
        read: ['"4k band" is the graphic EQ fader; "3.20 kHz" is the parametric EQ value', 'A frequency that repeats is grouped with a count'],
        cannot: ['Predicting feedback before it rings', 'Rings shorter than 0.3 s'],
      },
      room: {
        when: ['You want to know whether the room rings too long or the noise drowns the voice'],
        steps: ['Choose the room size (it sets the reverberation target)', 'Listen for about a minute at a seat while someone talks'],
        read: ['Reverberation is compared with the DIN 18041 target; an empty room rings longer than a full one', 'Bands with SNR below 15 dB are where the noise starts to cover the voice'],
        cannot: ['Measurements that play sound (impulse response, STIPA)', 'Absolute noise ratings (NC)'],
      },
      balance: {
        when: ['You want to fix boomy bass or missing treble at the seats'],
        steps: ['"Take reference" in front of the speakers (30 s of voice)', '"Measure here" at the seat you care about'],
        read: ['Only bands from 250 to 4k that differ by 3.5 dB or more are reported, as EQ moves', 'Measure while the same talker speaks; a different talker shows up as a "difference"'],
        cannot: ['Removing the phone microphone’s coloration (the two-place difference cancels it)', 'Judging the 125 and 8k bands'],
      },
      dynamics: {
        when: ['You want to even out the level between talkers', 'You are deciding whether and where to compress'],
        steps: ['Keep listening while someone talks (numbers after 60 s of voice)', 'Press "Split" when the talker changes or you insert a compressor. If "The speaker seems to have changed" appears, its button splits back at the point of the change', 'Compare the sections and the height of the voice peaks'],
        read: ['A difference of 2 LU or more between sections is material for per-talker gain or a compressor', 'The threshold guide is "usual voice + X dB": read the usual voice on the desk meter and add X'],
        cannot: ['Guessing settings such as the ratio', 'Catching every talker change (it misses about three in ten changes between similar voices, notices 10–15 s late, and never splits on its own)'],
      },
    },
  },
};
