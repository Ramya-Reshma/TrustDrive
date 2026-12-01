# 04: Inspection, QC & Offline Synchronization

All content is **[Proposed]**. It keeps the original plan's shot list, checklist sections,
damage tagging and QC loop, and adds versioning, scoring rules, sync and fraud controls.

## 1. Inspector authentication and roles

| Concern | Design |
|---|---|
| Roles | `inspector` (field), `senior_inspector` (can do certification inspections and train), `qc_reviewer`, `qc_lead` (force-release locks, reassign) |
| Login | Phone OTP → session bound to a **registered device** (`staff_devices`: device id, model, app version, push token). A new device needs a supervisor approval for staff roles |
| Session | Long-lived refresh (30 days) so inspectors can work offline. Access token 15 min, refreshed when online. Offline work is allowed with an expired access token; the sync request re-authenticates first |
| Deactivation | Revokes sessions; on next contact the app wipes local job data **after** uploading anything pending (or quarantines it server-side if the account is disabled) |
| Scope | An inspector sees only jobs assigned to them (+ their hub's unassigned pool if `self_assign` is enabled) |

## 2. Inspection workflow

### 2.1 Purposes
`evaluation` (for an acquisition case), `certification` (after refurb, before retail listing),
`pickup_check` (quick delta at purchase handover), `reinspection` (stale report / QC reject),
`dealer_service` (paid inspection for a dealer, later).
Each purpose links to its **template** (a pickup check is short; certification is full).

### 2.2 End-to-end flow

```mermaid
flowchart TD
  A["Job created<br/>(case evaluation / unit certification)"] --> B["Scheduled + assigned<br/>(ops or auto by zone/capacity)"]
  B --> C["Inspector app pulls job + template version<br/>job pinned to device (lease)"]
  C --> D["Travel → Check-in<br/>GPS + time, geofence check vs address"]
  D --> E["Vehicle identity verification<br/>reg plate photo, VIN/chassis photo + entry, engine no."]
  E --> F{"Identity matches<br/>case vehicle?"}
  F -- no --> F2["Flag mismatch → stop or continue as<br/>'identity_mismatch' (ops call)"]
  F -- yes --> G["Documents: RC, insurance, PUC, loan NOC, service book"]
  G --> H["Odometer: cluster photo + reading<br/>compare with history"]
  H --> I["Guided photo capture<br/>(shot requirements)"]
  I --> J["Damage tagging on diagram"]
  J --> K["Checklist by section<br/>engine · transmission · electrical · interior · exterior · tyres"]
  K --> L["Tyres per position, OBD codes"]
  L --> M["Test drive observations"]
  M --> N["Notes + seller declaration/signature"]
  N --> O["Local completeness validation"]
  O --> P["Submit (queued if offline)"]
  P --> Q["Server: submitted_pending_media → submitted"]
  Q --> R["QC review"]
  R -- approve --> S["Report generated v(n)"]
  R -- reshoot --> T["Targeted reshoot tasks"] --> I
  R -- reject --> U["New reinspection job"] --> B
```

### 2.3 Step details

| Step | Captured data | Validation / anti-fraud |
|---|---|---|
| **Check-in** | Device GPS, accuracy, server+device time | Distance from job address > configured radius → flag (not a block, since addresses are often wrong) |
| **Identity** | Reg plate photo, VIN plate photo + typed VIN (17 chars, checksum where applicable), engine no. | Normalized VIN must match vehicle record (if known) or is written to it as `pending_verification`; mismatch raises `identity_mismatch` |
| **Documents** | RC (front/back), insurance, PUC, NOC/loan letter, service records | Stored as `vehicle_documents` (restricted media); expiry dates entered; owner name vs seller name check |
| **Odometer** | Cluster photo (required), typed km | Must be ≥ last known reading in `vehicle_odometer_readings`; large jumps vs age → flag `odometer_suspect` |
| **Guided photos** | Per `shot_requirements`: code, label, overlay asset, required, min resolution, allow_gallery=false | In-app camera only for required shots; EXIF + device GPS stored; blur/darkness check on device (later) |
| **Damage** | `damage_marks`: panel code, x/y on diagram, type (scratch/dent/crack/rust/repaint/missing), severity 1–3, photo(s), est. repair cost (optional) | Each damage needs ≥ 1 close-up photo |
| **Checklist** | Answers per `checklist_items`: `ok/minor/major/na`, numeric, text; required photo when severity ≥ minor (config per item) | Required items must be answered |
| **Tyres** | Per position FL/FR/RL/RR/spare: brand, size, tread depth mm, DOT week/year, condition, photo | Tread < 1.6mm → automatic `major` |
| **Engine & transmission** | Checklist items + cold-start video (10–20s) + idle sound + gear-shift notes | Video required for certification template |
| **OBD** | Codes: code, description, status (stored/pending/permanent), freeze-frame notes; manual entry day 1 | Bluetooth OBD dongle integration later |
| **Test drive** | Distance, km before/after, steering, braking, gearbox, clutch, suspension, noises, AC, warning lights | Skippable only with a reason code (no permission, no road) |
| **Notes / declaration** | Free text, seller declaration (accident/flood history), seller signature (evaluation purpose) | — |

### 2.4 Checklist & shot templates (versioned)
- `checklist_templates(id, code, purpose, version, status draft|published|retired)` →
  `checklist_sections` → `checklist_items(code, label, input_type, options, requires_photo_on,
  weight, red_flag boolean, help_text, help_media)`.
- `shot_requirements(template_id, code, label, order, required, overlay_asset, angle_hint)`.
- **Inspections pin `template_id + version` at start.** Publishing a new version never changes in-flight
  inspections; the server accepts answers for the pinned version.
- Templates are edited only by `qc_lead`/admin; publish is audited.

### 2.5 Scoring and report generation
- Section score = 10 − weighted penalties (`minor` = w×1, `major` = w×3), floored at 0. Overall = weighted mean.
  (Formula versioned with the template.)
- **Red flags override scores**: flood, structural damage, odometer tamper, chassis repair, engine
  seizure → `retail_eligible = false` regardless of score. They feed routing eligibility.
- **Report** = immutable snapshot generated on QC approval:
  `inspection_reports(id, vehicle_id, inspection_id, version, scores jsonb, red_flags, summary,
  public_payload jsonb, internal_payload jsonb, pdf_media_id, generated_at, superseded_by)`.
  - `public_payload`: what customers see (no VIN digits beyond last 4, plate blurred, no seller data).
  - `internal_payload`: full data for ops/dealers.
- A listing references **a specific report version**. A newer report requires an explicit
  "update listing report" action, so a customer never sees a report change without trace.

## 3. Job assignment & scheduling

- `inspection_jobs(purpose, vehicle_id, case_id?, inventory_unit_id?, address, geo, window_start,
  window_end, assignee_id, hub_id, priority, status, lock_device_id, lock_expires_at, version)`.
- Day 1: ops assigns manually from a calendar/board showing inspector availability
  (`inspector_availability`) and zone. Later: suggestion by zone + capacity + skill.
- Seller self-scheduling of evaluation slots (from available capacity) in Phase 2+.
- Reassignment while `in_progress` requires `qc_lead`/ops permission and handles the device lease (§6.7).

## 4. Reinspection
Triggered by: QC reject, stale report (age > N days or km delta > X at re-route/re-list),
identity mismatch resolved, customer dispute. A reinspection is a **new `inspections` row** under a
new or reopened job. The old one stays as history; the new report version supersedes it.

## 5. QC approval workflow

```mermaid
stateDiagram-v2
  [*] --> submitted: all media uploaded
  submitted --> in_qc: reviewer claims (lock, 30-min lease)
  in_qc --> submitted: lease expires / reviewer releases
  in_qc --> reshoot_requested: findings on specific shots/items
  reshoot_requested --> in_progress: inspector app receives tasks
  in_progress --> submitted: reshoot uploaded
  in_qc --> rejected: unusable / fraud suspicion / wrong vehicle
  rejected --> [*]: reinspection job created (optionally different inspector)
  in_qc --> approved: all mandatory checks pass
  approved --> [*]: report generated, events emitted
```

**QC rules**
- QC sees photos side-by-side with answers and damage marks; each shot/item gets `ok`, `reshoot`
  (reason code: blurry, wrong angle, missing, dark, obstruction) or `adjust`.
- **QC cannot silently change inspector data.** Adjustments are stored as `qc_findings` with
  `original_value`, `adjusted_value` and a reason. The report uses the adjusted value and records
  that it was adjusted. Inspector quality metrics count adjustments.
- Reshoots are **targeted**: only the listed shots/items reopen; everything else stays locked.
- SLA timers (e.g. evaluation QC within 2 working hours) feed the ops task queue.
- Four-eyes rule: the inspector and QC reviewer must be different users (DB check + service check).
- `inspection.approved` triggers report generation, valuation (evaluation purpose), listing
  readiness (certification purpose) and notifications.

## 6. Offline synchronization architecture

### 6.1 Principles
1. **Local first:** every tap is saved to on-device SQLite immediately; photos go to the app's
   *document* directory (not cache, so the OS won't purge them).
2. **Client-generated IDs** (UUIDv7) for inspections, answers, media, damage marks, so every
   server write is an idempotent upsert.
3. **Append-only mutation queue** on the device, replayed in order per inspection.
4. **The server is the authority** on job assignment/status; the device is the authority on captured
   field data until submitted.
5. **Never discard field data.** If the server can't accept it (job reassigned/cancelled),
   it's stored in quarantine for ops to resolve.

### 6.2 Device storage

```
SQLite (encrypted at rest where supported, e.g. SQLCipher via expo-sqlite config)
  jobs(id, payload, server_version, status, lease_expires_at)
  templates(id, version, payload)
  inspections(id, job_id, template_version, local_status, started_at, submitted_at)
  answers(id, inspection_id, item_code, value, severity, note, updated_at)
  damage_marks(id, inspection_id, ...)
  media(id, inspection_id, shot_code?, answer_id?, damage_id?, file_uri, sha256, bytes,
        mime, captured_at, lat, lng, upload_state, server_media_id, attempts, last_error)
  mutations(id, inspection_id, seq, type, payload, state pending|sent|acked|failed, attempts,
            next_attempt_at, last_error)
  sync_state(last_pull_cursor, last_success_at)
File system: /documents/inspections/{inspectionId}/{mediaId}.jpg|.mp4
```

### 6.3 Sync protocol

```mermaid
sequenceDiagram
  participant App as Inspector app
  participant API as API /v1/inspector/sync
  participant R2 as R2 (private)
  Note over App: Online or offline: all actions write SQLite + queue
  App->>API: GET /sync?cursor=c (jobs, templates, reshoot tasks, cancellations)
  API-->>App: changes + new cursor
  App->>API: POST /sync/mutations [ {client_mutation_id, seq, type, payload}... ]
  API->>API: per mutation: idempotency check (client_mutation_id), validate lease + job state, upsert by client id
  API-->>App: results [{id, status: applied|duplicate|rejected, code}]
  loop each pending media
    App->>API: POST /media/upload-slots {client_media_id, sha256, bytes, mime, context}
    API-->>App: {media_id, presigned PUT (or multipart parts)}  (same answer if slot already exists)
    App->>R2: PUT bytes (resumable multipart for video)
    App->>API: POST /media/{id}/complete {sha256}
    API->>API: verify object size + sha256, mark uploaded, enqueue processing
  end
  App->>API: mutation SUBMIT_INSPECTION (queued like any other)
  API->>API: status submitted_pending_media until all referenced media are uploaded → submitted
```

### 6.4 Upload queue, retries, background upload
- Upload worker on device: concurrency 2 photos / 1 video; exponential backoff with jitter
  (5s → 10 min cap); network-type aware (videos optionally Wi-Fi only); resumes after app restart
  from SQLite state.
- Photos compressed on device before upload (long edge 2048px, JPEG q≈0.8, ~400–700 KB); the original
  is kept locally until the server confirms `uploaded`.
- Background: `expo-background-task` / task manager runs the queue periodically when the OS allows.
  **Android** is reliable enough; **iOS** background time is limited, so the app also keeps
  uploading in the foreground and shows a persistent "N items waiting" banner. This limitation
  is one reason for preferring company-issued Android devices (D6).
- Local cleanup: files deleted only after `uploaded` **and** the inspection is `approved`
  (or 14 days after upload), with a storage-pressure warning at 80% device storage.

### 6.5 Duplicate prevention
| Duplicate | Prevention |
|---|---|
| Same mutation sent twice (retry after timeout) | `client_mutation_id` stored in `platform.idempotency_keys` (scope = device) → `duplicate`, same result |
| Same media uploaded twice | `unique(inspection_id, client_media_id)`; upload-slot request is idempotent and returns the existing slot/object |
| Same photo bytes used for two different shots | Server checks `sha256` within the inspection → `qc_flag: duplicate_image`. App warns at capture time |
| Photo reused across vehicles (fraud) | Perceptual hash (pHash) computed in processing; match against other vehicles' media → QC flag (Phase 3+) |
| Two devices working the same job | Device lease (§6.7) |

### 6.6 Conflict handling
| Conflict | Behavior |
|---|---|
| Template updated while offline | Inspection keeps pinned version; server accepts it |
| Job **cancelled** while inspector worked offline | Mutations return `JOB_NOT_ACTIVE`; data goes to `inspection_quarantine`; ops decides (attach to new job / discard with reason). App shows "Job cancelled, data saved for ops" |
| Job **reassigned** to another inspector | Old device lease is invalid → quarantine as above; new assignee starts fresh unless ops merges |
| QC reshoot request arrives while a local edit is pending | Reshoot tasks only reopen listed items; edits to locked items are rejected with `ITEM_LOCKED` and shown to the inspector |
| Answer edited twice offline | Last write wins **per field** using device `updated_at` + seq; only one device can hold the lease so this is a single-writer case |
| Outdated submission (inspection done days ago, uploaded late) | Accepted, but `captured_at` vs `received_at` gap > threshold → QC flag `late_sync`. If the vehicle had a newer approved inspection meanwhile, the late one is marked `superseded_on_arrival` |
| Device clock wrong | Store device time and server receive time; skew > 5 min → flag; the server uses its own time for state transitions |

### 6.7 Job locking (device lease)
- Starting a job (`START_INSPECTION`) requires the job to be assigned to the user; the server records
  `lock_device_id`, `lock_expires_at = now + 72h` (renewed on every sync).
- If started **offline** (job already downloaded), the server confirms the lease on first sync. It
  succeeds if still assigned to this user; otherwise it's a conflict (quarantine).
- `qc_lead`/ops can force-release a lease (audited) when a device is lost.
- QC review uses a separate short lease (30 min) on `inspections` for reviewers.

### 6.8 Sync status UX
Each job and photo shows one of: **Saved on phone** · **Uploading 12/40** · **Synced** ·
**Needs attention** (rejected mutation, reshoot, conflict). Global header: last successful sync time and
pending count. A *"Send diagnostics"* action uploads the sync log to Sentry.

## 7. PWA vs React Native / Expo for the inspector app

| Requirement | PWA | Expo (React Native) |
|---|---|---|
| Reliable offline storage of 40–80 photos + videos per job | IndexedDB/OPFS; **iOS can evict** site data under storage pressure or after inactivity | Native file system, not evicted |
| Background upload after app is closed | Background Sync API **not supported on iOS Safari**; limited on Android | Background tasks (reliable on Android, limited on iOS) |
| Camera control (overlay, resolution, focus, torch) | `getUserMedia` workable but inconsistent across devices | expo-camera / vision-camera, full control |
| GPS while capturing | Yes (foreground) | Yes, plus better accuracy control |
| Bluetooth OBD (later) | Web Bluetooth not on iOS | Native modules available |
| Distribution & updates | Instant (URL) | EAS builds + OTA updates (JS); internal Play track / TestFlight |
| Dev cost | Reuse web stack | Separate app, but same TS, Zod contracts, domain package |
| Device management / wipe | Weak | Possible (MDM, app-level wipe) |

**Recommendation: Expo from the first inspector release.** This reverses the original plan's
"PWA is enough for v1". Losing field data or blocking inspectors on poor networks is an operational
failure, not a UX nit, and the original plan's own requirements (offline, background upload, overlays)
are exactly where PWAs are weakest. Target **Android first** on company-issued devices (D6); keep iOS
buildable. The customer side stays web (Next.js), where a PWA is enough.
