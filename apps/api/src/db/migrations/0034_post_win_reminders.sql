-- Dealer auction v2: one reminder per deadline (PDI due, payment due), so the job never repeats itself.
alter table auction.post_win add column pdi_reminded_at timestamptz;
alter table auction.post_win add column payment_reminded_at timestamptz;
-- The price at award, kept after any re-price from a mismatch claim.
alter table auction.post_win add column original_price_paise bigint;
