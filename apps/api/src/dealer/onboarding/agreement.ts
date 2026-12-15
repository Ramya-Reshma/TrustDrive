import type { AgreementMethod, DealerAgreementView } from '@trust-drive/contracts';
import PDFDocument from 'pdfkit';

/**
 * The Trust Drive dealer agreement the dealer signs at the end of onboarding.
 * Bump AGREEMENT_VERSION whenever the text changes: each signature records the version it covered.
 * The text is Trust Drive's own and must be reviewed by counsel before going live.
 */
export const AGREEMENT_VERSION = 'TD-DA-2026-12';
/** The privacy and signature clauses differ per signing method, so each has its own version. */
export const agreementVersion = (method: AgreementMethod) => (method === 'aadhaar' ? AGREEMENT_VERSION : `${AGREEMENT_VERSION}-OTP`);

export interface AgreementParty {
  dealerName: string;
  businessName: string;
  address: string;
  date: Date;
  method: AgreementMethod;
}

const day = (d: Date) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

export function agreementView(p: AgreementParty): DealerAgreementView {
  return {
    version: agreementVersion(p.method),
    title: 'Trust Drive Dealer Agreement',
    party: { dealer_name: p.dealerName, business_name: p.businessName, date: day(p.date) },
    sections: [
      {
        heading: 'Parties',
        body: [
          `This agreement is made on ${day(p.date)} between Trust Drive ("Trust Drive", "we") and ${p.businessName}, ${p.address}, represented by ${p.dealerName} ("the Dealer", "you").`,
        ],
      },
      {
        heading: '1. What this agreement covers',
        body: [
          'Trust Drive lists inspected used cars in auctions on its website and in the Trust Drive Partners app. Registered dealers may bid on them.',
          'Each car you win is also covered by a sale confirmation that records the car, the price and the payment and delivery terms. If that confirmation and this agreement differ, the confirmation applies to that car.',
        ],
      },
      {
        heading: '2. Joining and keeping your account',
        body: [
          'You confirm that the business details, photos and documents you gave during onboarding are true and your own, and you will tell us promptly if they change.',
          'We may ask you to verify your identity or documents again. We may limit or pause your account until that is done.',
          'Your registered mobile number is how you sign in and approve actions. Keep it and your codes to yourself: actions confirmed from your number are treated as yours.',
        ],
      },
      {
        heading: '3. Bidding and buying',
        body: [
          'A bid is an offer to buy the car at that price. The highest valid bid when the auction ends wins, subject to the seller accepting the price where the auction says so.',
          'You pay for a car you win within the time shown in the app, to the account Trust Drive names, and collect it as agreed. Delivery is confirmed with a one-time code sent to your registered number.',
          'The inspection report describes the car as inspected. Report differences at delivery through the process in the app.',
        ],
      },
      {
        heading: '4. Security deposit',
        body: [
          'You keep a refundable security deposit with Trust Drive to bid. Your buying limit depends on it.',
          'If you win a car and do not complete the purchase, a penalty set out in the app may be charged from the deposit. The rest of the deposit is refunded on request when nothing is pending.',
        ],
      },
      {
        heading: '5. Free trial',
        body: [
          'New dealers may use a 48-hour free trial while onboarding. During the trial you can bid within a small limit without a deposit. Cars won during the trial must be paid for and collected like any other.',
        ],
      },
      {
        heading: '6. Fair use',
        body: [
          'You will not bid on behalf of the seller, share accounts, or work with other bidders to hold prices down. We may cancel such bids, suspend the account and recover losses.',
        ],
      },
      {
        heading: '7. Privacy',
        body: [
          `We use your details, photos, documents and the location of your shop photo to verify you and to run the platform, as described in our privacy notice. ${
            p.method === 'phone_otp' ? 'The photos of your Aadhaar card are used only to verify who you are.' : 'Your Aadhaar number is used only for eSign through a licensed provider and is not stored by Trust Drive.'
          }`,
        ],
      },
      {
        heading: '8. Ending the agreement',
        body: ['Either side may end this agreement with seven days\' written notice. Purchases already made must still be completed, paid and delivered.'],
      },
      {
        heading: '9. Law',
        body: ['This agreement is governed by the laws of India. Disputes are first raised with Trust Drive support; if not settled within 30 days, the courts of Bengaluru have jurisdiction.'],
      },
      {
        heading: 'Signature',
        body: p.method === 'phone_otp' ? [`Accepted electronically by ${p.dealerName} for ${p.businessName}, with a one-time code sent to the registered mobile number. You agree that entering the code is your acceptance of this agreement.`] : [`Signed electronically with Aadhaar eSign by ${p.dealerName} for ${p.businessName}. An electronic signature with Aadhaar eSign has the same effect as a handwritten signature under the Information Technology Act, 2000.`],
      },
    ],
  };
}

export interface SignatureStamp {
  signerName: string;
  aadhaarLast4: string | null;
  phoneLast4: string | null;
  signedAt: Date;
  provider: string;
  txnId: string;
}

/** The agreement as a PDF with the eSign stamp on every page. */
export function renderAgreementPdf(view: DealerAgreementView, sig: SignatureStamp): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 70, left: 56, right: 56 }, info: { Title: `${view.title} (${view.version})`, Author: 'Trust Drive' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const W = doc.page.width - 112;
    const at = `${sig.signedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`;
    const stamp = sig.aadhaarLast4
      ? `Digitally signed by ${sig.signerName} (Aadhaar XXXX XXXX ${sig.aadhaarLast4}) on ${at} · ${sig.provider} eSign ${sig.txnId}`
      : `Accepted by ${sig.signerName} with a one-time code sent to mobile XXXXXX${sig.phoneLast4} on ${at} · reference ${sig.txnId}`;
    const footer = () => {
      // Write inside the bottom margin without pdfkit starting a new page, then put the cursor back.
      const { x, y } = doc;
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7).fillColor('#555555').text(stamp, 56, doc.page.height - 50, { width: W });
      doc.page.margins.bottom = bottom;
      doc.x = x;
      doc.y = y;
    };
    doc.on('pageAdded', footer);
    footer();
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#111111').text(view.title, 56, 56, { width: W, align: 'center' });
    doc.font('Helvetica').fontSize(8).fillColor('#555555').text(`Version ${view.version}`, { width: W, align: 'center' });
    doc.moveDown(1.2);
    for (const s of view.sections) {
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#111111').text(s.heading, { width: W });
      doc.moveDown(0.3);
      for (const para of s.body) {
        doc.font('Helvetica').fontSize(9.5).fillColor('#222222').text(para, { width: W, align: 'justify' });
        doc.moveDown(0.4);
      }
      doc.moveDown(0.4);
    }
    doc.end();
  });
}
