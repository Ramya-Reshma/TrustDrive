/** Mirrors of the API contracts the app uses (packages/contracts/src/dealer-onboarding.ts, auction.ts). */
export type OnboardingStep = 'business' | 'photos' | 'kyc' | 'deposit' | 'documents';

export interface OnboardingView {
  organisation_id: string;
  status: string;
  first_name: string;
  last_name: string;
  city: string;
  steps: { step: OnboardingStep; done: boolean; deferred?: boolean }[];
  business: { business_name: string; gstin: string | null; address: string; operating_city_slugs: string[] } | null;
  deposit: { required_paise: number; held_paise: number; paid: boolean };
  agreement: { version: string; signed: boolean; signed_at: string | null; aadhaar_last4: string | null; document_media_id: string | null };
  can_submit: boolean;
  submitted_at: string | null;
  trial: { available: boolean; started: boolean; ends_at: string | null; active: boolean; hours: number; buying_limit_paise: number };
  bidding_blocked_reasons: string[];
}

export interface AgreementView {
  version: string;
  title: string;
  sections: { heading: string; body: string[] }[];
  party: { dealer_name: string; business_name: string; date: string };
}

export interface City {
  slug: string;
  name: string;
  state: string;
}

export interface AuctionView {
  id: string;
  auction_number: string;
  format: string;
  title: string;
  year: number | null;
  km: number | null;
  fuel: string | null;
  transmission: string | null;
  city: string;
  status: string;
  start_price_paise: number;
  end_at: string;
  current_bid_paise: number | null;
  bid_count: number | null;
  my_bid_paise: number | null;
  my_status: 'winning' | 'outbid' | 'not_bidding';
  min_next_bid_paise: number;
  photos: { url: string; label: string | null }[];
  report: { overall_score: number; sections: { code: string; label: string; score: number }[]; red_flags: string[] } | null;
  server_time: string;
}
