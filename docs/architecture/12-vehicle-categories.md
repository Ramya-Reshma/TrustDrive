# 12: Vehicle categories (passenger now, commercial later)

Status: approved 2026-12-13. Roadmap only; each phase gets its own plan before code changes.

Part of the [roadmap](../ROADMAP.md).

## 6. Vehicle categories

### 6.1 Principle
> **Scope:** only the passenger category is built. Commercial vehicles are not planned for building; this design only keeps adding them later easy. The "later" column describes what a future project would add, not planned work.

There is one core vehicle record, and each category adds its own specifications. The core holds what every vehicle has:
- ID and category
- make, model and variant
- year
- registration and/or chassis or serial number
- usage reading
- owners, location and photos

Everything that differs between categories lives in **category settings**, which Admin edits and which are versioned like inspection templates are today. No category gets its own tables, modules or apps.

```
vehicle.categories                passenger · goods · passenger_commercial · equipment
  ├── enabled (passenger only at launch), labels (en, ta), usage unit (km or engine hours)
  ├── identity rule               registration required? chassis/serial format
  ├── body types                  hatchback, SUV… │ pickup, tipper, trailer… │ bus, minibus │ excavator, loader…
  ├── specification definitions   versioned list of attributes (below)
  ├── document requirements       RC, insurance… │ + permit, fitness certificate, road tax │ invoice, serial plate
  ├── inspection template(s)      checklist, photo shots, tyre/axle layout, damage diagram, scoring weights
  ├── valuation + routing rules   cost tables, margins, eligible routes
  ├── commercial rules            auction format, increments, deposit multiplier, buyer's premium, reservation amount
  └── search configuration        which specifications are filters, sort options, card fields
```

### 6.2 Specification model
- **`vehicle.attribute_definitions`** describes each attribute:
  - category, code, labels in English and Tamil
  - type: number, choice, yes/no or text
  - unit, minimum and maximum, choice options, required or optional
  - flags: searchable, filter, shown on card, shown on report
  - the version of the category settings it belongs to
- **`vehicle.vehicles.specs`** (JSONB) stores a vehicle's values, together with the settings version they were checked against.
- **Validation** lives in `packages/domain`. It builds a check from the definitions, and the API, all four apps and the Admin editor use that same check, so a value refused in one place is refused everywhere.
- **Kept as columns:** fields that all categories share and that search uses heavily: make, model, variant, year, fuel, transmission, colour. Today's passenger data does not move.

| Category | Example specifications (stored in `specs`) |
|---|---|
| Passenger (launch) | body type, seats, engine cc, airbags, sunroof |
| Goods | gross vehicle weight, payload, axle configuration, body type (open, closed, tipper), permit type, fitness certificate expiry |
| Buses | seating capacity, AC, body builder, permit type (stage or contract carriage), fitness certificate expiry |
| Equipment | engine hours, machine type, operating weight, bucket capacity, serial number |

### 6.3 What each part of the system does with categories

| Area | How it handles categories |
|---|---|
| **Inspection** | Each template belongs to a category: checklist sections and weights, photo shots, damage diagram and tyre or axle layout (for example 4 tyres plus a spare, a 10-tyre truck or tracks). The Inspector app already downloads the template with each job, so it shows whatever the job's template defines. Scoring and integrity checks read the template instead of fixed car rules. Reports are drawn from the template's sections |
| **Inspectors** | Inspectors are certified per category; booking and auto-assignment offer only certified inspectors |
| **Valuation and routing** | Rules are kept per category |
| **Search** | Filters, sorting and card fields come from the category's search configuration. Category pages use their own addresses (for example `/buy/trucks`) |
| **Dealers** | A dealer chooses the categories they trade and may need extra papers for a category. Auction invitations, the feed and wanted-vehicle alerts use those categories. One deposit; the buying limit can differ per category |
| **Auctions** | Format, duration, bid steps, buyer's premium and penalties come from the category's rules (today they are one fixed policy) |
| **Inventory, enquiries, bookings** | Same tables. The kind of visit depends on the category, such as a test drive, or later a site demonstration for equipment |
| **Money** | Same ledger and the same invoices, payouts and refunds. Every entry already links to a vehicle, so reports can be split by category. Tax rates per category wait for the accountant |
| **Transfer of papers** | The document checklist comes from the category; goods vehicles and buses add permit and fitness papers. Equipment may follow another process, to confirm with legal |
| **Admin** | Screens for categories, specification definitions, templates (draft, published, retired, as today), document lists and commercial rules. Publishing a new version never changes vehicles or inspections already made under an older one |

### 6.4 What changes before launch (passenger only)
Only small changes that are expensive to retrofit once real data exists. None of them shows anything new to users.
1. Add a `vehicle.categories` table with one enabled row, `passenger`, and a `category_code` on vehicles, models, inspection templates, valuation, routing and commission rules, and listings (search). Existing rows default to `passenger`.
2. Add the empty `specs` column and attribute definitions for passenger only. Today's columns stay.
3. Tyre positions and the "tyre readings required" flag come from the template instead of the fixed list (`REQUIRED_TYRES` and the `fl/fr/rl/rr/spare` database check). Passenger keeps the same values.
4. Usage readings record a unit (km), so engine hours can be added later without a migration of old data.
5. Auction and reservation amounts are looked up by category. Passenger keeps today's values from `AUCTION_POLICY`.
6. Search filters and spec forms in the new websites and apps are built from the category configuration, so they need no redesign later.

### 6.5 Built today, launch, and later

| | Today | Launch (passenger) | Later, if commercial vehicles are added |
|---|---|---|---|
| Category model | Cars assumed throughout | Categories table, `passenger` only | Enable goods, then buses, then equipment |
| Specifications | Fixed columns | Fixed columns plus passenger definitions | Definitions for each new category |
| Inspection | 2 car templates, fixed 4 tyres | Templates linked to a category, tyre layout from the template | New templates, axle layouts, damage diagrams, inspector certification |
| Search | Fuel, transmission, price, km | Filters from configuration | Category tabs and category filters |
| Dealers | All cars | Category field on dealers (passenger) | Dealers pick categories, extra papers |
| Auctions and fees | One fixed policy | Rules looked up by category | Separate rules per category |
| Papers and transfer | Car RC transfer | Unchanged | Permit and fitness papers; equipment process |
| Admin configuration | Templates seeded in the database code | Template editor (passenger) | Category, specification and rules editors |

---

