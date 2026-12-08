-- Verified listings, admin review: inspection instructions and the submission's current inspection. See ADR 0016.

-- What the admin wants the inspector to look at. Shown to the assigned inspector only.
alter table inspection.inspection_jobs add column instructions text check (length(instructions) <= 2000);

-- The inspection booked for a verified-listing submission (the latest one when it was re-inspected).
alter table acquisition.listing_submissions add column inspection_job_id uuid references inspection.inspection_jobs (id);
create index listing_submissions_job_idx on acquisition.listing_submissions (inspection_job_id) where inspection_job_id is not null;
