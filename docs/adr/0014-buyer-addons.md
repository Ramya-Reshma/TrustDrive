# ADR 0014: Buyer add-ons (warranty, roadside assistance, service packs)

Date: 2026-12-02 · Status: accepted

## Context

The data model planned sale-order items for warranty, roadside assistance (RSA) and service packs, and
the chart of accounts already had 4300 add-on revenue. Nothing sold them.

## Decisions

1. **A catalog** (`commerce.addon_products`). Each product has a price, the partner's cost, the partner's
   name, the cover term, and eligibility limits by car age and km. The new permission `addon.manage`
   (pricing manager, admin) edits price, cost and availability; cost must stay below price. Three
   products are seeded: 1-year warranty, 1-year RSA, and a 2-service pack.
2. **Add-ons are items on the sale order** (`commerce.sale_order_items`). Each item snapshots the name,
   price, cost and term at the moment it is added, so later price changes do not alter existing orders.
   - Who can change them: the buyer or sales staff, only while the order waits for payment. Removal is
     refused if more has already been paid than the new total.
   - One of each per order.
   - The order keeps `addons_paise`, so the balance, over-payment checks and "paid in full" all use car
     plus add-ons.
3. **On delivery, in the same transaction:**
   - Each add-on gets a certificate number. Cover runs from the Indian calendar day of delivery for the
     term.
   - Revenue: Dr 2100 deposits / Cr 4300 add-on revenue.
   - The partner's charge: Dr 5600 (new account, cost of add-ons) / Cr 2300 payable to vendors.
4. **Where buyers see them:**
   - The car page shows the eligible add-ons.
   - The reservation page, once a sale order exists, lets the buyer add or remove them and shows car,
     add-ons, total, paid and balance.

## Consequences

- Add-on revenue and margin show up per car and in the reports' income lines.
- GST on add-ons waits for decision D2, like the rest of the platform.
- Claims, renewals and the partner integrations that issue real policies are out of scope. The
  certificate number is Trust Drive's own reference.
