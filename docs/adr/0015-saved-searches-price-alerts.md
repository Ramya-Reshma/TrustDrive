# ADR 0015: Saved searches and price alerts

Date: 2026-12-02 · Status: accepted

## Context

The design expects the publish flow to "notify matching price alerts" (docs/architecture/08-api-and-flows.md).
Buyers could keep a wishlist but heard nothing when a matching car arrived or a price dropped.

## Decisions

1. **Saved searches** (`listing.saved_searches`).
   - **Filters:** city, make, fuel, gearbox, price range, minimum year and maximum km. The public search
     gains the year and km filters too.
   - **Limits:** at most 10 per person, no duplicates, alerts on by default, and a readable name made from
     the filters ("Hyundai · under ₹6 L · Bengaluru").
   - **Where:** saved from the Buy page; listed in the account with the number of cars that match now.
2. **What triggers an alert:**

   | Event | Who is told |
   |---|---|
   | Car published (outbox `listing.published`) | Every saved search the car matches |
   | Price drop (outbox `listing.price_changed`, new) | People who wishlisted the car (`price_alert`, on by default) |
   | Price drop that brings the car into a search's range | That search ("now in your budget"); searches already told about this car are not told again |

   Price rises are silent.
3. **Who is never told, and how alerts are sent.**
   - The car's own seller never gets an alert about it.
   - Each person gets at most 5 alerts a day (India day); the rest are skipped.
   - Alerts go through the notification centre: in-app, plus WhatsApp or SMS by preference, never marked
     essential.
   - The dedupe key is per search and car, or per price-change event, so a replay never sends twice.

## Consequences

- Buyers come back for new stock without polling the site.
- Matching loads every active saved search for each published car. That's fine for thousands of searches;
  past that, prefilter by city and make in SQL, or index searches by those fields.
- Skipped alerts (over the daily cap) are not queued for later. A daily digest is the natural next step.
