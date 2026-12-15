/**
 * Alerts on a dealer's phone. They show on a locked screen, so they never carry a registration number, a phone number,
 * an amount or the dealer's own price limit: only what happened and which car, in the dealer's language.
 */
export const PUSH_KINDS = ['outbid', 'auto_bid_passed', 'ending', 'starting', 'wanted', 'won', 'offer', 'check', 'check_soon', 'pay', 'pay_soon', 'claim', 'delivery', 'deposit_low', 'invoice_overdue'] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

type Texts = Record<PushKind, { title: string; body: (car: string) => string }>;

const en: Texts = {
  outbid: { title: 'You are outbid', body: (car) => `${car}. Open to bid again.` },
  auto_bid_passed: { title: 'Your auto-bid was passed', body: (car) => `${car}. Open to bid again.` },
  ending: { title: '2 minutes left', body: (car) => `${car}. Open to bid.` },
  starting: { title: 'Bidding starts in 15 minutes', body: (car) => `${car}. Open to see the car.` },
  wanted: { title: 'A car you want is coming', body: (car) => `${car}. Open to see the car.` },
  won: { title: 'You won the car!', body: (car) => `${car}. Open and confirm it now.` },
  offer: { title: 'Trust Drive has sent you a price', body: (car) => `${car}. Open and answer.` },
  check: { title: 'Check your car', body: (car) => `${car}. Open to see the time limit.` },
  check_soon: { title: 'Check your car soon', body: (car) => `${car}. The time limit is near.` },
  pay: { title: 'Pay for your car', body: (car) => `${car}. Open to see the time limit.` },
  pay_soon: { title: 'Pay for your car soon', body: (car) => `${car}. The time limit is near.` },
  claim: { title: 'Your claim has an answer', body: (car) => `${car}. Open to read it.` },
  delivery: { title: 'Your delivery is booked', body: (car) => `${car}. Open to see the time.` },
  deposit_low: { title: 'Your deposit is low', body: () => 'Add money to keep bidding.' },
  invoice_overdue: { title: 'An invoice is overdue', body: () => 'Open to see it. Bidding is paused until it is paid.' },
};

const ta: Texts = {
  outbid: { title: 'வேறொருவர் அதிகம் கேட்டார்', body: (car) => `${car}. திறந்து மீண்டும் கேளுங்கள்.` },
  auto_bid_passed: { title: 'உங்கள் ஆட்டோ ஏல விலையைத் தாண்டிவிட்டார்கள்', body: (car) => `${car}. திறந்து மீண்டும் கேளுங்கள்.` },
  ending: { title: 'இன்னும் 2 நிமிடம் மட்டுமே', body: (car) => `${car}. திறந்து ஏலம் கேளுங்கள்.` },
  starting: { title: '15 நிமிடத்தில் ஏலம் தொடங்கும்', body: (car) => `${car}. திறந்து காரைப் பாருங்கள்.` },
  wanted: { title: 'நீங்கள் தேடும் கார் வருகிறது', body: (car) => `${car}. திறந்து காரைப் பாருங்கள்.` },
  won: { title: 'நீங்கள் காரை வென்றீர்கள்!', body: (car) => `${car}. திறந்து இப்போதே உறுதி செய்யுங்கள்.` },
  offer: { title: 'Trust Drive உங்களுக்கு ஒரு விலை அனுப்பியுள்ளது', body: (car) => `${car}. திறந்து பதில் சொல்லுங்கள்.` },
  check: { title: 'உங்கள் காரைச் சரிபாருங்கள்', body: (car) => `${car}. திறந்து கடைசி நேரத்தைப் பாருங்கள்.` },
  check_soon: { title: 'காரை விரைவில் சரிபாருங்கள்', body: (car) => `${car}. நேரம் முடியப் போகிறது.` },
  pay: { title: 'உங்கள் காருக்குப் பணம் செலுத்துங்கள்', body: (car) => `${car}. திறந்து கடைசி நேரத்தைப் பாருங்கள்.` },
  pay_soon: { title: 'விரைவில் பணம் செலுத்துங்கள்', body: (car) => `${car}. நேரம் முடியப் போகிறது.` },
  claim: { title: 'உங்கள் புகாருக்குப் பதில் வந்துள்ளது', body: (car) => `${car}. திறந்து படியுங்கள்.` },
  delivery: { title: 'டெலிவரி நேரம் முடிவானது', body: (car) => `${car}. திறந்து நேரத்தைப் பாருங்கள்.` },
  deposit_low: { title: 'உங்கள் டெபாசிட் குறைவாக உள்ளது', body: () => 'தொடர்ந்து ஏலம் கேட்க பணம் சேருங்கள்.' },
  invoice_overdue: { title: 'ஒரு இன்வாய்ஸ் தாமதமாகிவிட்டது', body: () => 'திறந்து பாருங்கள். பணம் செலுத்தும் வரை ஏலம் நிறுத்தப்படும்.' },
};

export function pushText(kind: PushKind, locale: 'en' | 'ta' | null, car: string): { title: string; body: string } {
  const t = (locale === 'ta' ? ta : en)[kind];
  return { title: t.title, body: t.body(car) };
}

const MINUTE = 60;
const SHORT_LIVED: Partial<Record<PushKind, number>> = { ending: 2 * MINUTE, outbid: 15 * MINUTE, auto_bid_passed: 15 * MINUTE, starting: 15 * MINUTE };
/** How long a phone that is off may still get the alert later. "2 minutes left" is worse than nothing an hour later. */
export const pushLifeSeconds = (kind: PushKind): number => SHORT_LIVED[kind] ?? 24 * 60 * MINUTE;
