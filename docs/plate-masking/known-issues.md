# Plate masking: known issues

## Pre-existing test failure: `load-live.test.ts`, "B" p95 bid latency

Fails on clean `main` (commit 19634f7) without any plate-masking code. The limit is 300 ms; it measured:

| Run | Result |
|---|---|
| main, dev servers running | 1032 ms |
| main, quiet machine | 2377.5 ms (105.6 s file) |
| this branch, runs 1 to 3 | 708 ms, 408 ms, 447 ms |

It measures this Windows machine's embedded Postgres under a burst, not the masking code.

## Order-dependent timeouts in shared-queue tests

These tests drain queues shared by the whole suite, so their run time depends on how much earlier test files left behind:
- `acquisition.test.ts`, "outbox dispatch notifies the seller exactly once": drains the whole outbox and notification queue;
- `auction-feed.test.ts`, "starting soon … ending soon": runs the alert scan over every auction in the test database.

They pass when run alone. In full-suite runs the backlog grows with every test file (the masking tests add cars and auctions), and they went past the default 30 s limit. Both now have a 120 s limit, with a comment saying why.

## Masking limitations

- Covers are rectangles around the model's boxes (the model gives no corners). Tilted plates are covered by the padded rectangle; a staff correction can draw a 4-point polygon.
- Public copies published before masking (raw front and rear photos) still exist in the public bucket at unguessable URLs. They are no longer linked from any page. Deleting them needs a storage delete, which the storage layer does not have yet.
- Report PDFs generated before this change keep their old photos until they are generated again.
- The drawing tool for corrections is API-only for now.
