-- The dealer agreement can be accepted with a one-time code sent to the dealer's own registered number.
-- No Aadhaar number is asked for then, so its last four digits are optional; the number's last four are kept instead.
alter table identity.dealer_esign_requests alter column aadhaar_last4 drop not null;
alter table identity.dealer_esign_requests add column phone_last4 text check (phone_last4 is null or phone_last4 ~ '^[0-9]{4}$');
alter table identity.dealer_esign_requests add constraint dealer_esign_signer_chk check (aadhaar_last4 is not null or phone_last4 is not null);
