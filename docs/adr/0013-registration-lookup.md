# ADR 0013: Registration (VAHAN) lookup

Date: 2026-12-02 · Status: accepted

## Context

The design plans registration lookups through a licensed RC/VAHAN data provider. They would fill in and
check a car's details and catch cars we must not buy: stolen, blacklisted, suspended, or with a loan
(docs/architecture/01-system-and-stack.md; provider decision D8, still open). We relied on the seller's
word and on staff reading the RC.

## Decisions

1. **A provider port** (`RegistrationProvider`) with two implementations for now:
   - **`simulated`:** a deterministic fake register for development and tests. Numbers in the "ZZ" series
     pick an outcome by their last digits: not found, blacklisted, loan, theft, expired insurance, third
     owner, suspended.
   - **`none`:** lookups switched off.

   Production refuses `simulated`, so it runs with `none` until D8 is settled. The licensed provider
   becomes one more implementation of the port.
2. **When lookups run.**
   - Automatically for every new seller lead (outbox `case.created`), reusing a result younger than 24
     hours, since lookups are paid.
   - On demand by staff with the new permission `vehicle.lookup` (ops, pricing, admin).

   Each result is kept in `vehicle.registration_lookups` with its flags.
3. **Lookups fill only gaps.** Year, fuel, colour, make and model are written to the vehicle only where
   they are empty, never over what staff entered.
4. **Flags:**

   | Finding | Severity |
   |---|---|
   | Theft reported | critical |
   | Blacklisted | critical |
   | Registration not active | critical |
   | Chassis on the record differs from ours | critical |
   | Loan on record (the NOC will be needed) | warning |
   | Fitness certificate expired | warning |
   | More owners than declared | warning |
   | Record not found | warning |
   | Insurance or PUC expired | info |

5. **Critical flags stop the car.** Creating an offer, scheduling an auction and publishing a listing all
   return `409 REGISTRATION_BLOCKED`, and an ops task is opened. An admin (`acquisition.route.override`)
   may accept the findings with a written reason (audited); that closes the task.

## Consequences

- Fraud and legal problems surface at intake rather than after money has moved.
- Nothing changes in production until a provider is chosen. Choosing one means writing its adapter and
  setting `REGISTRATION_LOOKUP_PROVIDER`.
- The seller-facing sell form does not yet use the lookup to pre-fill details. That needs the real
  provider's consent and privacy terms.
