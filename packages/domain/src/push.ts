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
  outbid: { title: 'உங்களை விட அதிக ஏலம் வந்துள்ளது', body: (car) => `${car}. மீண்டும் ஏலம் கேட்க திறக்கவும்.` },
  auto_bid_passed: { title: 'உங்கள் தானியங்கி ஏலத்தைத் தாண்டிவிட்டார்கள்', body: (car) => `${car}. மீண்டும் ஏலம் கேட்க திறக்கவும்.` },
  ending: { title: 'இன்னும் 2 நிமிடம் மட்டுமே', body: (car) => `${car}. ஏலம் கேட்க திறக்கவும்.` },
  starting: { title: '15 நிமிடத்தில் ஏலம் தொடங்கும்', body: (car) => `${car}. காரைப் பார்க்க திறக்கவும்.` },
  wanted: { title: 'நீங்கள் தேடும் கார் வருகிறது', body: (car) => `${car}. காரைப் பார்க்க திறக்கவும்.` },
  won: { title: 'காரை வென்றீர்கள்!', body: (car) => `${car}. திறந்து இப்போதே உறுதி செய்யவும்.` },
  offer: { title: 'Trust Drive உங்களுக்கு ஒரு விலை அனுப்பியுள்ளது', body: (car) => `${car}. திறந்து பதில் சொல்லவும்.` },
  check: { title: 'உங்கள் காரைப் பார்த்து சரிபார்க்கவும்', body: (car) => `${car}. கடைசி நேரத்தைப் பார்க்க திறக்கவும்.` },
  check_soon: { title: 'காரை விரைவில் சரிபார்க்கவும்', body: (car) => `${car}. நேரம் முடியப் போகிறது.` },
  pay: { title: 'உங்கள் காருக்குப் பணம் செலுத்தவும்', body: (car) => `${car}. கடைசி நேரத்தைப் பார்க்க திறக்கவும்.` },
  pay_soon: { title: 'விரைவில் பணம் செலுத்தவும்', body: (car) => `${car}. நேரம் முடியப் போகிறது.` },
  claim: { title: 'உங்கள் புகாருக்குப் பதில் வந்துள்ளது', body: (car) => `${car}. படிக்க திறக்கவும்.` },
  delivery: { title: 'கார் தரும் நேரம் முடிவானது', body: (car) => `${car}. நேரத்தைப் பார்க்க திறக்கவும்.` },
  deposit_low: { title: 'உங்கள் டெபாசிட் குறைவாக உள்ளது', body: () => 'தொடர்ந்து ஏலம் கேட்க பணம் சேர்க்கவும்.' },
  invoice_overdue: { title: 'ஒரு பில்லின் கடைசி தேதி முடிந்துவிட்டது', body: () => 'பார்க்க திறக்கவும். பணம் செலுத்தும் வரை ஏலம் நிறுத்தப்பட்டுள்ளது.' },
};

export function pushText(kind: PushKind, locale: 'en' | 'ta' | null, car: string): { title: string; body: string } {
  const t = (locale === 'ta' ? ta : en)[kind];
  return { title: t.title, body: t.body(car) };
}

const MINUTE = 60;
const SHORT_LIVED: Partial<Record<PushKind, number>> = { ending: 2 * MINUTE, outbid: 15 * MINUTE, auto_bid_passed: 15 * MINUTE, starting: 15 * MINUTE };
/** How long a phone that is off may still get the alert later. "2 minutes left" is worse than nothing an hour later. */
export const pushLifeSeconds = (kind: PushKind): number => SHORT_LIVED[kind] ?? 24 * 60 * MINUTE;
