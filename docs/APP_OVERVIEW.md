# Used-Car Marketplace: App Overview (mobile-first)

> **Superseded for architecture by [docs/architecture/README.md](architecture/README.md)** (Trust Drive
> architecture review, 2026-12-01). This file is kept as the original product sketch. Where the two
> disagree (data model, inspector PWA vs Expo, Supabase/Cloudinary), the architecture docs win.

Planning document for an **original** used-car buy/sell app, inspired by how Spinny
structures its product. Use your own name, branding, photos, copy and data. Do not
copy Spinny's code, images, listings or text.

Source of findings (2026-12-01): rea passive network capture of spinny.com, plus a read
of public pages (home, city listings, car detail, sell) at a 375px phone width.

---

## 1. What we observed

### Architecture (from the rea network capture)
| Observation | What it means for us |
|---|---|
| Web app served from `www.spinny.com`, versioned JS bundles on a static CDN host (`spinny-web/2.0.383/...desktop.js`) | Separate desktop/mobile bundles chosen per device. We'll use **one responsive build** instead. |
| JSON REST API on a separate origin (`api.spinny.com/v3/api/...`), e.g. `user/me`, `catalogue/make-list?popular_count` | Separate API service with versioned routes |
| Image/media CDN on its own host | Store images in object storage behind a CDN |
| Feature-flag service (GrowthBook) | A/B tests & feature toggles. Optional for v1 |
| Lottie animations for the stats section | Nice-to-have polish |
| Marketing/analytics: GA4, Google Ads, Meta pixel, WebEngage (push/CRM), Quora, Criteo-type retargeting | Start with one analytics tool. Add marketing tags later |
| SEO-friendly URLs: `/used-cars-in-<city>/s/`, `/buy-used-cars/<city>/<make>/<model>/<variant-slug>/<id>/` | Use server-side rendering + slug URLs for Google ranking |

### Mobile UX patterns
- **Top bar**: hamburger menu, city selector, wishlist (heart).
- **Search bar** with rotating placeholder ("Search by price / brand / model").
- **Bottom tab bar**: Home · Buy Car · Add Car · Sell Car · Account.
- **Home**: hero banner → big "Buy car" / "Sell car" cards → service grid (Insurance,
  Loans, Check car price, Check challan, FASTag, Exchange) → "Find my car" quiz →
  "How it works" → FAQs.
- **Listings**: sticky Filter / Sort bar, quick filter chips (Price, Make+Model, Fuel,
  Year, Transmission, Body type, Color), vertical car cards, and a **3-step "find your
  dream car" onboarding modal** (budget → … ) on first visit.
- **Car card**: year + make/model, price (Lakh), variant, EMI/month, km, fuel,
  transmission, RTO code, hub location, a "reason to buy" tag.
- **Car detail page**: photo gallery (100+ photos), price + starting EMI, highlights,
  basic info (reg year, owners, insurance, RTO), **quality report with scores per
  system**, benefits (warranty, 5-day money back, buyback), add-on protection plans,
  specs, features, **EMI calculator with sliders**, similar cars, FAQs, sticky
  **"Book now" / "Free test drive"** bottom buttons.
- **Sell flow**: multi-step "quick price estimate" wizard.

---

## 2. Your app: feature scope

### MVP (build first)
1. **City selection** (saved per user)
2. **Listings** with filters (price, brand/model, fuel, year, transmission, body type), sort, infinite scroll
3. **Car detail page**: gallery, key info, specs/features, inspection summary, EMI calculator
4. **Wishlist** (favourites)
5. **Phone-OTP login** + account page
6. **Book test drive** (home or hub, choose slot) → request goes to admin
7. **Sell your car** wizard: reg number / make-model-year-km → estimate range → book inspection
8. **Admin panel**: add/edit cars, upload photos, manage bookings and sell leads

### Phase 2
- Loan eligibility form, insurance & extras as lead forms
- "Find my car" quiz (budget → body type → fuel) feeding the filters
- Car comparison, recently viewed, price-drop alerts
- Reservation payment (refundable token) via Razorpay
- Installable PWA (add to home screen, push notifications)

### Later
- Native app (React Native / Expo) reusing the same API
- Feature flags, A/B tests, CRM/marketing integrations

---

## 3. Recommended tech stack (mobile-first)

| Layer | Choice | Why |
|---|---|---|
| Frontend | **Next.js (App Router) + TypeScript + Tailwind CSS** | SSR for SEO URLs, one responsive build, easy mobile layouts |
| UI kit | shadcn/ui (Sheet/Drawer for filters, Dialog, Slider) | Bottom sheets & sliders work well on phones |
| PWA | `next-pwa` / manifest + service worker | Installable, app-like on Android/iOS |
| Backend | Next.js API routes (or separate NestJS later) | Simple to start |
| Database | **PostgreSQL** via Supabase (or Neon) + Prisma | Relational data, full-text search |
| Auth | Supabase Auth or Firebase Auth (phone OTP) | OTP is the norm for Indian users |
| Images | Supabase Storage / Cloudinary + `next/image` | Resized, lazy-loaded photos |
| Payments (Phase 2) | Razorpay | UPI, cards, netbanking |
| Analytics | GA4 or PostHog | One tool is enough for v1 |
| Hosting | Vercel (frontend + API), Supabase (DB) | Free tiers to start |

---

## 4. Data model (starting point)

```
City(id, name, slug)
Hub(id, city_id, name, address, lat, lng)
Make(id, name, slug) → Model(id, make_id, name, slug, body_type)
Car(id, model_id, variant, year, reg_year, km_driven, fuel, transmission,
    owners, color, rto_code, price, hub_id, status[available|reserved|sold],
    insurance_valid_till, insurance_type, highlights[], created_at)
CarImage(id, car_id, url, position, category[exterior|interior|engine|tyres|dents])
InspectionReport(id, car_id, overall_score, core_systems, supporting_systems,
    interiors_ac, exteriors_lights, wear_tear, notes)
CarFeature(car_id, category, name)
User(id, phone, name, email, city_id)
Wishlist(user_id, car_id)
TestDriveBooking(id, user_id, car_id, type[home|hub], slot_at, address, status)
SellLead(id, user_id, reg_number, make, model, year, km, city_id,
         estimate_min, estimate_max, inspection_slot_at, status)
```

---

## 5. Screens (mobile layouts, 375px first)

| Screen | Key components |
|---|---|
| Home | Top bar (menu, city, wishlist), search, Buy/Sell cards, services grid, how-it-works, FAQ, **bottom nav** |
| Listings | Sticky filter/sort bar → bottom-sheet filters, chip row, car card list, empty state |
| Car detail | Swipeable gallery, price + EMI, section tabs (Overview / Report / Specs / EMI), sticky bottom CTA |
| EMI calculator | Sliders for down payment & tenure, monthly EMI, breakup |
| Test drive booking | Home/hub toggle, date/slot picker, address, confirm |
| Sell car wizard | Step 1 car details → step 2 condition → step 3 estimate → book inspection |
| Login | Phone → OTP |
| Account | Profile, bookings, sell requests, wishlist |
| Admin | Car CRUD + photo upload, bookings table, leads table |

EMI formula: `EMI = P·r·(1+r)^n / ((1+r)^n − 1)`, where `r` = annual rate / 12 / 100 and `n` = months.

---

## 6. Build order

1. Scaffold Next.js + Tailwind + Prisma + Supabase; seed DB with ~30 sample cars (your own data)
2. Mobile shell: top bar, bottom nav, city selector
3. Listings page + filters (server-side filtering, URL query params)
4. Car detail page + EMI calculator
5. Phone OTP login, wishlist
6. Test-drive booking
7. Sell-car wizard with a simple price-estimate rule
8. Admin panel
9. PWA manifest, SEO metadata, sitemap, Lighthouse mobile audit
10. Deploy to Vercel

---

## 7. Plan: analyse the Android APK from your phone

**Yes, it's possible.** rea has Android tools that read an APK without running it. It
can also pull the APK off your phone over USB (adb). On this PC, `adb` and Java 17 are
already installed. `apktool` is missing and is only needed to decode resources and strings.

**Goal:** learn the app's *structure* (screens, navigation, permissions, SDKs, which
features are native vs web views). Don't copy its code, images or text. Decompiling a
third-party app can break its terms of use, so treat this as research only.

### Steps
1. **Phone**: turn on Developer options → USB debugging. Connect by USB and accept the
   "Allow USB debugging" prompt on the phone.
2. **Find & pull the APK** (Spinny usually ships as a *split APK set*: `base.apk` +
   `split_config.*.apk`):
   - `rea list-adb-devices` → confirm the phone shows as `device`
   - `rea resolve-adb-packages spinny` → get the package name
   - `rea pull-adb-package <package>` → copies every APK in the set, with SHA-256 digests
3. **Inspect without running it**:
   - `rea inspect-android-package base.apk`: manifest, activities (= screens),
     permissions (camera, location…), deep links, services
   - `rea identify-flutter-build base.apk`: checks whether it's Flutter, React Native or
     native Kotlin/Java (decides which tools are useful next)
   - `rea search-android-classes base.apk`: list packages/classes → spot SDKs
     (payments, analytics, maps, chat, push)
   - `rea decode-android-resources base.apk` (needs apktool): layouts, string resources
     → screen and flow names
4. **Focus on one feature at a time** (e.g. filter flow, EMI calculator, test-drive
   booking) with `inspect-android-class` / `trace-android-references`.
5. **Write findings** into this doc as "observed → our design". Then build our version.

### What you'll get vs. what you won't
| You'll learn | You won't get |
|---|---|
| List of screens and navigation, deep-link URL patterns | Server code, pricing logic, databases |
| Permissions and hardware use (camera, GPS) | Usable source code to ship (and you shouldn't) |
| Third-party SDKs (payments, maps, analytics) | Data that only exists on their servers |
| UI flow names and string labels | |

If the app is obfuscated (likely), class names will be scrambled (`a.b.c`). Screen,
manifest and resource names usually still give a good overview.

---

## 8. Plan: Inspector / service-person app

A second app (or a role inside the same app) for field staff who inspect cars, take
photos and log every detail. Inspections feed the **quality report** and **gallery**
on the customer car page.

### Roles
| Role | Can do |
|---|---|
| **Inspector** (service person) | See assigned jobs, inspect car, capture photos, fill checklist, submit |
| **Supervisor / QC** | Review submissions, request re-shoots, approve → publish listing |
| **Admin** | Manage users, hubs, checklist templates, pricing |
| Customer | Only sees the approved, published result |

### Where inspections come from
1. **Sell lead** (customer wants to sell): inspector visits the customer's home → inspection → price offer
2. **Stock refurb**: car at a hub → re-inspection after repairs → listing photos

### Inspector app screens (mobile-first, works offline)
1. **Login** (phone OTP, role = inspector)
2. **My jobs** today: list with address, slot, map link, status (assigned / in progress / submitted / re-shoot)
3. **Job start**: check-in (GPS + timestamp), confirm car identity
   - Scan/enter **registration number**, **VIN/chassis no.**, engine no.
   - Photo of RC, insurance, PUC; odometer photo + km reading
4. **Guided photo capture** (the core feature)
   - Fixed shot list with an outline overlay: front, front-left 45°, left, rear-left,
     rear, rear-right, right, front-right, roof, dashboard, odometer, front seats, rear
     seats, boot, engine bay, each tyre (tread close-up), spare, keys
   - Each shot: retake, auto-compress, required/optional flag, progress bar (e.g. 18/24)
   - **Damage tagging**: tap a car diagram → choose part → type (scratch / dent /
     crack / rust / repaint) + severity → attach close-up photo
   - Short videos: engine start sound, cold start
5. **Checklist**, grouped by system (matches the customer quality report)
   - Core: engine, transmission, chassis, flood check, odometer tamper check
   - Supporting: fuel, ignition, battery, cooling
   - Interiors & AC: seats, AC cooling, infotainment, windows, locks
   - Exteriors & lights: panels, glass, lights, mirrors
   - Wear & tear: tyres (tread depth mm), brakes, clutch, suspension
   - Each item: OK / Minor / Major / N/A, plus a note and an optional photo
   - Test drive notes, OBD scanner error codes (manual entry first)
6. **Features & specs confirmation**: tick features present (sunroof, cruise…)
7. **Summary & submit**: auto-calculated section scores, missing-items warnings,
   customer signature (for sell leads), submit → uploads in the background
8. **Re-shoot requests** from QC appear as a to-do list

### Supervisor / QC web screens
- Review queue → side-by-side photos + checklist → approve / reject items / request re-shoot
- Pick gallery cover photo & order, blur number plate, then **Publish to listing**
- Inspector performance: jobs/day, re-shoot rate

### Data model additions
```
StaffUser(id, phone, name, role[inspector|qc|admin], hub_id, active)
InspectionJob(id, type[sell_lead|stock], car_id?, sell_lead_id?, assigned_to,
    scheduled_at, address, status[assigned|in_progress|submitted|reshoot|approved],
    checkin_at, checkin_lat, checkin_lng, submitted_at, approved_by, approved_at)
ChecklistTemplate(id, version, name)
ChecklistItem(id, template_id, section, code, label, input_type[ok_minor_major|number|text|bool],
    requires_photo, weight)
InspectionAnswer(id, job_id, item_id, value, severity, note)
InspectionMedia(id, job_id, shot_code?, answer_id?, damage_id?, type[photo|video],
    url, thumb_url, width, height, taken_at, lat, lng, device_id, status[ok|reshoot],
    sha256)
DamageMark(id, job_id, part_code, x, y, damage_type, severity, note)
VehicleDocs(job_id, reg_no, vin, engine_no, rc_photo, insurance_photo, odometer_km)
AuditLog(id, actor_id, entity, entity_id, action, before_json, after_json, at)
```
`InspectionReport` (section 4) is then **generated from the approved answers**, so
scores aren't typed in by hand.

### Key technical decisions
| Need | Approach |
|---|---|
| Phone camera with overlay, works in weak network | **PWA** in the same Next.js app is enough for v1 (camera input + IndexedDB queue). If you need more camera control or a long offline period, build the inspector app in **React Native (Expo)** later |
| Offline-first | Save answers + photos locally (IndexedDB / SQLite), sync queue with retry; job lock so two people can't edit the same job |
| Big photo uploads | Compress on device (~1600px, ~300KB), upload directly to storage with **signed URLs**, resumable, background |
| Trust & audit | GPS + timestamp on check-in and photos, file hash, `AuditLog` on every change, photos are never overwritten (new version instead) |
| Privacy | Auto/manual number-plate blur before publishing; customer documents visible only to staff |
| Access control | Role-based permissions (Supabase Row Level Security): inspectors see only their assigned jobs |

### Build order (after the customer MVP's listings & car page)
1. Staff roles + login, admin can create users and assign jobs
2. Inspector "My jobs" + job detail + check-in
3. Guided photo capture + upload pipeline (signed URLs, compression)
4. Checklist from template + damage diagram
5. Offline queue & sync
6. QC review queue → approve → auto-create/update `Car`, `CarImage`, `InspectionReport`
7. Number-plate blur, audit log, inspector stats
8. (Optional) Native React Native inspector app

---

## 9. Open unknowns
- The rea capture timed out (20s provider limit) before page steps finished, so we only
  have home-page network metadata (no response bodies). Listing/detail API shapes were
  not captured, and the data model above is our own design.
- How Spinny prices sell estimates is not visible publicly. Your app needs its own rule
  (e.g. depreciation by age + km + condition) or a pricing data provider.
