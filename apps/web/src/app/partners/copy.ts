import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';

/**
 * Every word on the Trust Partners page (/partners), in English and Tamil, so a translator edits one file.
 * Amounts and time limits come from AUCTION_POLICY: when the rules change, the page changes with them.
 * The Tamil was written for dealers who read simple Tamil; have a native speaker check it before launch.
 */

export type Lang = 'en' | 'ta';

export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'ta', label: 'தமிழ்' },
];

/** The "Call us" number. Placeholder: replace with the real dealer help line before launch. */
export const PARTNER_HELP_PHONE = { tel: '+910000000000', display: '+91 00000 00000' };

/** City names in Tamil, by slug; any other city shows its English name. */
export const CITY_TA: Record<string, string> = {
  bengaluru: 'பெங்களூரு',
  chennai: 'சென்னை',
  hyderabad: 'ஹைதராபாத்',
  pune: 'புனே',
  mumbai: 'மும்பை',
  'delhi-ncr': 'டெல்லி NCR',
};

const P = AUCTION_POLICY;
const deposit = formatINR(P.dealerDepositPaise);
const penalty = formatINR(P.defaultPenaltyPaise);
const lakhs = (P.dealerDepositPaise * P.buyingLimitMultiplier) / 100 / 1_00_000;
const limitEn = `₹${lakhs.toLocaleString('en-IN')} lakh`;
const limitTa = `₹${lakhs.toLocaleString('en-IN')} லட்சம்`;

const en = {
  programme: 'Trust Partners',
  forDealers: 'For used-car dealers',
  langGroup: 'Language',

  hero: {
    title: 'Buy inspected cars from real owners.',
    lead: 'Bid from your phone. We check every car before you see it.',
    join: 'Join Trust Partners',
    open: 'Open your dealer page',
    free: 'Applying is free.',
    call: 'Questions? Call us',
    checked: 'Checked at 200+ points',
    picture: 'Drawing of a car with a green tick: inspected by Trust Drive',
  },

  why: {
    title: 'Why dealers join',
    items: [
      { icon: 'report', title: 'Every car is inspected', body: 'Our inspector checks the car and takes photos. You read the full report before you bid.' },
      { icon: 'key', title: 'Cars from owners', body: "Owners sell their own cars through Trust Drive. We also sell cars from Trust Drive's own stock." },
      { icon: 'phone', title: 'Bid from your phone', body: 'Live auctions show the current price and the time left. Bid from your shop or on the road.' },
      { icon: 'papers', title: 'Help with the papers', body: 'We follow the RC transfer until the new RC is in your name.' },
    ],
  },

  steps: {
    title: 'How to start',
    lead: 'Four steps, all from your phone.',
    items: [
      { title: 'Sign in with your mobile number', body: 'We send you a one-time code (OTP). No password to remember.' },
      { title: 'Fill the form and send 3 papers', body: 'Your shop name, GSTIN, address and city, then photos of your papers. We check them in about one working day.' },
      { title: `Pay the ${deposit} deposit`, body: "Send it to Trust Drive's bank account. It is refundable. Our team records it for you." },
      { title: 'Start bidding', body: `With the deposit paid, you can buy cars worth up to ${limitEn} at a time.` },
    ],
  },

  papers: {
    title: 'Papers you need',
    lead: 'A clear photo from your phone, or a PDF, is fine.',
    optional: 'Only if you have one',
    items: [
      { name: 'GSTIN certificate', note: null, required: true },
      { name: 'Company PAN card', note: null, required: true },
      { name: 'Cancelled cheque', note: 'Shows us your bank account', required: true },
      { name: 'Trade licence', note: null, required: false },
    ],
  },

  money: {
    title: 'Money, made clear',
    rows: [
      { label: 'Security deposit', amount: deposit, body: 'Paid once, before your first bid. It is refundable.' },
      { label: 'Buying limit', amount: limitEn, body: `Your top bids and the cars you have won but not paid for can add up to ${limitEn}. Pay for a car and that amount is free again.` },
      { label: "Buyer's fee", amount: 'Per car', body: 'Added to each car you win, and shown on your invoice.' },
    ],
    feeAsk: 'Call us for the fee table before you bid.',
  },

  win: {
    title: 'After you win a car',
    lead: 'Each step has a time limit. The app shows it.',
    within: (h: number) => `Within ${h} hours`,
    items: [
      { title: 'Confirm the car', hours: P.confirmHours, body: 'Open the car in the app and press "Confirm purchase".' },
      { title: 'Check the car yourself', hours: P.pdiHours, body: 'See the car, then press "The car matches its report" in the app. If something is wrong, send a claim with photos.' },
      { title: 'Pay', hours: P.paymentHours, body: 'Pay the seller or Trust Drive, as the app shows.' },
      { title: 'Take the car', hours: null, body: 'Pick it up or get it delivered. We follow the RC transfer to your name.' },
    ],
  },

  rules: {
    title: 'Rules to remember',
    items: [
      { title: 'Finish every car you win', body: `If you do not confirm, check or pay in time, ${penalty} is taken from your deposit and you get a strike.` },
      { title: `${P.maxStrikes} strikes stop your account`, body: `After ${P.maxStrikes} strikes your account is suspended and you cannot bid.` },
      { title: 'Pay invoices on time', body: 'If an invoice is overdue, bidding stops until it is paid.' },
    ],
  },

  faq: {
    title: 'Questions dealers ask',
    items: [
      { q: 'Do I get the deposit back?', a: 'Yes, it is refundable. Money is taken from it only if you win a car and do not finish the purchase.' },
      { q: 'Do I need a GST number?', a: 'Yes. Trust Partners is for registered dealers. You enter your GSTIN in the form.' },
      { q: 'How do I know when new cars come up?', a: 'We message you when a new auction opens in the cities you buy in. You can also save the cars you want and get an alert.' },
      { q: 'Can I see the car before I pay?', a: `Yes. After you confirm, you have ${P.pdiHours} hours to check the car yourself.` },
      { q: 'How long does approval take?', a: 'Usually one working day after we get your papers.' },
    ],
    citiesQ: 'Which cities do you work in?',
    citiesA: (list: string) => `Right now: ${list}.`,
    citiesUnknown: 'Call us to ask about your city.',
  },

  closing: {
    title: 'Start with your mobile number',
    body: 'Sign in, fill the form and send your papers.',
  },
};

export type Copy = typeof en;

const ta: Copy = {
  programme: 'Trust Partners',
  forDealers: 'பழைய கார் டீலர்களுக்கு',
  langGroup: 'மொழி',

  hero: {
    title: 'உரிமையாளர்களின் கார்கள், முழுச் சோதனையுடன்.',
    lead: 'உங்கள் போனிலேயே ஏலம் கேளுங்கள். ஒவ்வொரு காரையும் நாங்கள் முதலில் சோதிக்கிறோம்.',
    join: 'Trust Partners-ல் சேருங்கள்',
    open: 'உங்கள் டீலர் பக்கத்தைத் திறக்கவும்',
    free: 'விண்ணப்பிக்கக் கட்டணம் இல்லை.',
    call: 'சந்தேகமா? எங்களை அழையுங்கள்',
    checked: '200-க்கும் மேற்பட்ட சோதனைகள்',
    picture: 'பச்சை டிக் உள்ள கார்: Trust Drive சோதனை செய்தது',
  },

  why: {
    title: 'டீலர்கள் ஏன் சேர்கிறார்கள்',
    items: [
      { icon: 'report', title: 'ஒவ்வொரு காரும் சோதிக்கப்பட்டது', body: 'எங்கள் இன்ஸ்பெக்டர் காரைச் சோதித்து, புகைப்படங்கள் எடுக்கிறார். ஏலம் கேட்கும் முன் முழு ரிப்போர்ட்டையும் படிக்கலாம்.' },
      { icon: 'key', title: 'உரிமையாளர்களின் கார்கள்', body: 'உரிமையாளர்கள் தங்கள் சொந்தக் காரை Trust Drive மூலம் விற்கிறார்கள். Trust Drive-இன் சொந்த ஸ்டாக் கார்களும் உண்டு.' },
      { icon: 'phone', title: 'போனிலேயே ஏலம்', body: 'நேரடி ஏலத்தில் இப்போதைய விலையும் மீதமுள்ள நேரமும் தெரியும். கடையிலிருந்தோ பயணத்திலோ ஏலம் கேளுங்கள்.' },
      { icon: 'papers', title: 'ஆவணங்களில் உதவி', body: 'புதிய RC உங்கள் பெயருக்கு வரும் வரை RC மாற்றத்தை நாங்கள் கவனிக்கிறோம்.' },
    ],
  },

  steps: {
    title: 'எப்படித் தொடங்குவது',
    lead: 'நான்கு படிகள். எல்லாம் உங்கள் போனிலேயே.',
    items: [
      { title: 'உங்கள் மொபைல் எண்ணுடன் உள்நுழையுங்கள்', body: 'உங்களுக்கு ஒரு OTP அனுப்புவோம். பாஸ்வேர்டு தேவையில்லை.' },
      { title: 'படிவத்தை நிரப்பி 3 ஆவணங்களை அனுப்புங்கள்', body: 'கடையின் பெயர், GSTIN, முகவரி, ஊர். பிறகு ஆவணங்களின் புகைப்படங்கள். பொதுவாக ஒரு வேலை நாளில் சரிபார்ப்போம்.' },
      { title: `${deposit} டெபாசிட் செலுத்துங்கள்`, body: 'Trust Drive வங்கிக் கணக்குக்கு அனுப்புங்கள். இது திரும்பக் கிடைக்கும் தொகை. எங்கள் குழு அதைப் பதிவு செய்யும்.' },
      { title: 'ஏலம் கேட்கத் தொடங்குங்கள்', body: `டெபாசிட் செலுத்தியதும், ஒரே நேரத்தில் ${limitTa} வரை மதிப்புள்ள கார்களை வாங்கலாம்.` },
    ],
  },

  papers: {
    title: 'தேவையான ஆவணங்கள்',
    lead: 'தெளிவான போன் புகைப்படம் அல்லது PDF போதும்.',
    optional: 'இருந்தால் மட்டும்',
    items: [
      { name: 'GSTIN சான்றிதழ்', note: null, required: true },
      { name: 'நிறுவன PAN கார்டு', note: null, required: true },
      { name: 'கேன்சல் செய்த செக்', note: 'உங்கள் வங்கிக் கணக்கைக் காட்ட', required: true },
      { name: 'டிரேட் லைசென்ஸ்', note: null, required: false },
    ],
  },

  money: {
    title: 'பணம் பற்றி தெளிவாக',
    rows: [
      { label: 'பாதுகாப்பு டெபாசிட்', amount: deposit, body: 'முதல் ஏலத்துக்கு முன் ஒருமுறை செலுத்த வேண்டும். இது திரும்பக் கிடைக்கும்.' },
      { label: 'வாங்கும் வரம்பு', amount: limitTa, body: `நீங்கள் முன்னிலையில் உள்ள ஏலங்களும், எடுத்து இன்னும் பணம் செலுத்தாத கார்களும் சேர்ந்து ${limitTa} வரை இருக்கலாம். ஒரு காருக்குப் பணம் செலுத்தியதும் அந்தத் தொகை மீண்டும் கிடைக்கும்.` },
      { label: 'வாங்குபவர் கட்டணம்', amount: 'ஒரு காருக்கு', body: 'நீங்கள் எடுக்கும் ஒவ்வொரு காருக்கும் சேர்க்கப்படும்; உங்கள் இன்வாய்ஸில் இருக்கும்.' },
    ],
    feeAsk: 'ஏலம் கேட்கும் முன் கட்டண விவரத்துக்கு எங்களை அழையுங்கள்.',
  },

  win: {
    title: 'ஏலத்தில் கார் கிடைத்த பிறகு',
    lead: 'ஒவ்வொரு படிக்கும் நேர வரம்பு உண்டு. ஆப்பில் தெரியும்.',
    within: (h: number) => `${h} மணி நேரத்துக்குள்`,
    items: [
      { title: 'காரை உறுதி செய்யுங்கள்', hours: P.confirmHours, body: 'ஆப்பில் காரைத் திறந்து "Confirm purchase" அழுத்துங்கள்.' },
      { title: 'காரை நேரில் பாருங்கள்', hours: P.pdiHours, body: 'காரைப் பார்த்த பிறகு ஆப்பில் "The car matches its report" அழுத்துங்கள். ஏதேனும் தவறு இருந்தால், புகைப்படங்களுடன் புகார் அனுப்புங்கள்.' },
      { title: 'பணம் செலுத்துங்கள்', hours: P.paymentHours, body: 'ஆப்பில் காட்டியபடி விற்பவருக்கோ Trust Drive-க்கோ செலுத்துங்கள்.' },
      { title: 'காரை எடுத்துச் செல்லுங்கள்', hours: null, body: 'காரை நேரில் எடுத்துச் செல்லுங்கள் அல்லது டெலிவரி பெறுங்கள். RC உங்கள் பெயருக்கு மாறும் வரை நாங்கள் கவனிக்கிறோம்.' },
    ],
  },

  rules: {
    title: 'நினைவில் கொள்ள வேண்டிய விதிகள்',
    items: [
      { title: 'எடுத்த ஒவ்வொரு காரையும் முடியுங்கள்', body: `நேரத்தில் உறுதி செய்யவோ, காரைச் சரிபார்க்கவோ, பணம் செலுத்தவோ இல்லை என்றால், உங்கள் டெபாசிட்டிலிருந்து ${penalty} எடுக்கப்படும்; ஒரு எச்சரிக்கையும் (strike) கிடைக்கும்.` },
      { title: `${P.maxStrikes} எச்சரிக்கைகள் வந்தால் கணக்கு நிறுத்தம்`, body: `${P.maxStrikes} எச்சரிக்கைகளுக்குப் பிறகு உங்கள் கணக்கு நிறுத்தப்படும்; ஏலம் கேட்க முடியாது.` },
      { title: 'இன்வாய்ஸ்களை நேரத்தில் செலுத்துங்கள்', body: 'ஏதேனும் இன்வாய்ஸ் தாமதமானால், அது செலுத்தப்படும் வரை ஏலம் கேட்க முடியாது.' },
    ],
  },

  faq: {
    title: 'டீலர்கள் கேட்கும் கேள்விகள்',
    items: [
      { q: 'டெபாசிட் திரும்பக் கிடைக்குமா?', a: 'ஆம், திரும்பக் கிடைக்கும். ஏலத்தில் கார் எடுத்து, வாங்குவதை முடிக்காவிட்டால் மட்டுமே அதிலிருந்து பணம் எடுக்கப்படும்.' },
      { q: 'GST எண் தேவையா?', a: 'ஆம். Trust Partners பதிவு பெற்ற டீலர்களுக்கானது. படிவத்தில் உங்கள் GSTIN-ஐ உள்ளிடுவீர்கள்.' },
      { q: 'புதிய கார்கள் வரும்போது எப்படித் தெரியும்?', a: 'நீங்கள் வாங்கும் ஊர்களில் புதிய ஏலம் வரும்போது உங்களுக்கு மெசேஜ் அனுப்புவோம். நீங்கள் தேடும் காரைச் சேமித்து வைத்தால், அது வரும்போது அலர்ட் கிடைக்கும்.' },
      { q: 'பணம் செலுத்தும் முன் காரைப் பார்க்கலாமா?', a: `ஆம். உறுதி செய்த பிறகு, காரை நேரில் பார்க்க ${P.pdiHours} மணி நேரம் உண்டு.` },
      { q: 'அனுமதி கிடைக்க எவ்வளவு நாள் ஆகும்?', a: 'ஆவணங்கள் கிடைத்த பிறகு, பொதுவாக ஒரு வேலை நாள்.' },
    ],
    citiesQ: 'எந்த ஊர்களில் இருக்கிறீர்கள்?',
    citiesA: (list: string) => `இப்போது: ${list}.`,
    citiesUnknown: 'உங்கள் ஊர் பற்றி அறிய எங்களை அழையுங்கள்.',
  },

  closing: {
    title: 'உங்கள் மொபைல் எண்ணுடன் தொடங்குங்கள்',
    body: 'உள்நுழைந்து, படிவத்தை நிரப்பி, ஆவணங்களை அனுப்புங்கள்.',
  },
};

export const COPY: Record<Lang, Copy> = { en, ta };
