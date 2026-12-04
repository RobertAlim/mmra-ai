# MMRA IT Solutions – AI CCTV Operations Platform
## Architecture & delivery plan (Phase 1 baseline)

This document covers the architecture, entity relationships, agent design, phase plan,
external services and AI cost model. It is updated at the end of every phase.

---

## 1. Application architecture

```
Browser (desktop / tablet / phone)
   │  HTTPS · httpOnly session cookie · no API keys ever reach the browser
   ▼
Next.js 16 (App Router) on Vercel ── proxy.ts: security headers, passes the path to the layout guard
   ├─ src/app/(app)/…        Server Components (UI)  → page guard enforceRoute() → lib/*
   ├─ src/app/actions/*      Server Actions (forms)  → requirePermission() → lib/*
   ├─ src/app/api/*          Webhooks, website chat, /api/cron (Vercel Cron)
   └─ src/components/ui      shadcn/ui components (Tailwind CSS v4)
   ▼
Business logic – src/lib (no UI code)
   ├─ auth.ts, rbac.ts, security.ts   sessions, roles/permissions, rate limits, audit log
   ├─ projects.ts                     project records + 12-step workflow state
   ├─ approvals.ts, approval-actions  approval dashboard + owner checkpoints
   ├─ ai/provider.ts                  the only path to AI: model per agent/tier, retries,
   │                                  concurrency limit, token & cost logging, budget guard
   ├─ agents/registry.ts              agent definitions, permissions, schedules
   ├─ scheduler/engine.ts             background runner (agent schedules, analysis)
   ├─ cctv/pricing.ts                 deterministic pricing engine (no AI arithmetic)
   ├─ sales/*, comms/*                CRM, communications, follow-ups, quotations, deals
   ▼
PostgreSQL on Neon (Drizzle ORM, SQL migrations in /drizzle)
Cloudflare R2 – lib/storage/r2.ts – all objects under assets/{dev|prod}/mmra/cctv (R2_ENV), private bucket,
   presigned upload/download URLs; Phase 3 stores inspection photos, videos, PDFs, voice notes (metadata in PostgreSQL)
Brevo transactional email API (EMAIL_DRIVER=brevo; SMTP driver kept as fallback)
OpenAI API (default) / Anthropic (optional) – server-side only
```

**Key decisions**

| # | Decision | Why |
|---|---|---|
| ADR-1 | PostgreSQL (Neon) via `node-postgres` pool; embedded **PGlite** for local dev and tests (`DATABASE_URL=pglite://…`) | Same SQL and migrations everywhere; tests run against real PostgreSQL with no server to install |
| ADR-2 | DB-backed sessions (random token, only SHA-256 stored) instead of stateless JWT | Instant revocation on deactivation or password change; auditable sign-ins |
| ADR-3 | Roles and permissions stored in DB, defined in code (`lib/rbac.ts`) and synchronized by `npm run setup` | Single source of truth, reviewable in code review |
| ADR-4 | Authorization enforced three times: layout guard, page guard (`enforceRoute`), action guard (`requirePermission`) | Next.js renders pages in parallel with layouts, so a layout-only check could still load data |
| ADR-5 | All arithmetic, prices, quantities, status transitions done in code; AI only for language and analysis | Spec §11; prevents invented prices or measurements |
| ADR-6 | Background work = Vercel Cron → `/api/cron` every minute + DB lease to prevent overlap; `agent_tasks` queue table for retries | Serverless-friendly; no extra infrastructure |
| ADR-7 | JSON stored as `text`, validated with zod in the service layer | Keeps the migrated Sales module unchanged; may move to `jsonb` per table when queried |

---

## 2. Entity relationships (Phase 1 + carried-over Sales module)

```mermaid
erDiagram
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : grants
  roles ||--o{ role_permissions : includes
  permissions ||--o{ role_permissions : in
  users ||--o{ sessions : signs_in
  clients ||--o{ client_contacts : has
  clients ||--o{ client_activities : history
  client_contacts ||--o{ projects : site_contact
  clients ||--o{ leads : generates
  clients ||--o{ projects : owns
  leads ||--o| projects : becomes
  projects ||--o{ project_activities : history
  projects ||--o{ tasks : has
  projects ||--o{ approvals : needs
  leads ||--o{ messages : conversation
  leads ||--o{ follow_ups : schedule
  leads ||--o{ proposals : quoted
  proposals ||--o{ proposal_items : "immutable price lines"
  proposals ||--o| project_handoffs : approved_into
  project_handoffs ||--o| projects : authorizes
  users ||--o{ projects : "assigned technician / sales"
  ai_agents ||--o{ agent_tasks : queue
  agent_tasks ||--o{ agent_executions : runs
  agent_tasks ||--o{ agent_messages : handoffs
  agent_executions }o--|| ai_agents : by
  agent_usage_logs }o--o| projects : cost_of
  audit_logs }o--o| projects : about
```

Tables added in later phases (already designed, not yet migrated):
- **Phase 3 (built)** `site_inspections`, `inspection_areas` (dimensions live on the area), `inspection_drawings`, `camera_locations`, `cable_measurements`, `inspection_equipment`, `power_assessments`, `inspection_attachments`, `inspection_notes`, `inspection_submissions` (conflicts are handled by row versioning + notes instead of a `sync_conflicts` table)
- **Phase 4 (built)** `technical_reports` (calculations, AI draft and recommendations stored as validated JSON), `technical_bom_items`, `technical_validations`; work queued in the existing `agent_tasks`
- **Phase 5 (built)** `suppliers`, `supplier_prices` (versioned; one ACTIVE row per item × supplier), `item_price_history` (append-only). `products` is kept as the item master (new columns `standard_cost`, `price_source`, `selected_supplier_price_id`, `selection_outdated`, `notes`) and `pricing_rules` keeps the markups – categories stay a fixed list – so the existing sales flow keeps working
- **Phase 6 (built)** `quotations`, `quotation_items`, `quotation_item_mappings`; approvals use the existing `approvals` table (`QUOTATION_APPROVAL`, `DISCOUNT`); `products.pack_qty/pack_unit` for unit conversion.
- **Phase 7 (built)** `proposal_templates`, `client_proposals` (sections, recipient, release approval, archive snapshot, PDF key + SHA-256, share token, send/response). Legacy lead-based `proposals` kept read-only.

Conventions: UUID keys; `created_at`/`updated_at` timestamptz; `deleted_at` soft delete on business records;
`numeric(14,2)` money; foreign keys with explicit `ON DELETE`; indexes on status, foreign keys and time columns.

---

## 3. Agent architecture & communication flow

| Agent | Key | Model tier (default) | Inputs → Outputs | Permission boundary |
|---|---|---|---|---|
| Coordinator / Orchestrator (AI CEO) | `executive.ceo` | Standard | Owner instructions, workflow state → task assignments, missing-info requests, daily briefing | Cannot approve, price or send official documents |
| Sales (client requirements) | `sales.lead_qualification` | Advanced | Conversations, lead data → structured requirements, missing-info list, qualification | CRM updates only; outbound messages pass the policy engine |
| Technical | `cctv.solutions_engineer` | Advanced | Inspection data, photos, plans → design, BOM draft, risks (labelled verified / drawing / AI estimate / assumption) | Cannot validate its own output; supervisor validation required |
| Quotation | `cctv.quotation` | Economy | Validated BOM + price DB → cost breakdown (computed by code), flagged missing prices | No price invention; discounts escalate to the owner |
| Proposal | `sales.proposal` | Advanced | Approved quotation + validated design → proposal draft | Cannot change price, scope or commitments; release needs owner approval |
| Sales & Marketing dept. | `sales.*` | Mixed | Leads, campaigns, follow-ups | Existing module – unchanged rules |

```mermaid
sequenceDiagram
  participant O as Owner
  participant C as Coordinator
  participant S as Sales Agent
  participant T as Technician (human)
  participant TA as Technical Agent
  participant TS as Tech Supervisor (human)
  participant Q as Quotation Agent
  participant P as Proposal Agent
  S->>C: structured requirements (+ missing info)
  C->>C: create project (Step 2), assign technician
  T->>C: inspection submitted (Phase 3)
  C->>TA: HANDOFF analyse inspection (agent_messages)
  TA-->>C: design + BOM draft, or REQUEST_INFO to technician
  C->>TS: validation task
  TS-->>C: validated BOM
  C->>Q: HANDOFF price validated BOM
  Q-->>O: approval: quotation release (amount, supporting docs)
  O-->>C: approve / reject / revise
  C->>P: HANDOFF draft proposal
  P-->>O: approval: proposal release
  O-->>C: approve → client communication allowed
```

Handoffs are stored in `agent_messages`; queued work in `agent_tasks` (status, attempts, `run_after`);
each run in `agent_executions`; tokens and cost in `agent_usage_logs`. Phase 8 wires the Coordinator to
these tables end-to-end; Phase 1 creates them.

---

## 4. Development phases

| Phase | Scope | Status |
|---|---|---|
| 1 Foundation | Next.js 16, PostgreSQL/Neon + migrations, secure auth, 6 roles with RBAC, layout & dashboard redesign, core schema, audit log, test suite; Brevo email, R2 storage path | **Done** |
| 2 CRM & projects | Clients & contacts (primary contact, history, archive/restore), structured client requirements with missing-info detection, Sales Agent requirement intake → Coordinator handoff, lead→project carry-over, project filters/board, assignment notifications, archive/restore for clients, contacts, projects, leads | **Done** |
| 3 Site inspection | Mobile inspection editor (areas, floor-plan sketching, photo annotation, cable measurements with per-camera/area/building/type totals and roll-based purchase quantities, equipment, storage and power calculators with shown formulas), R2 direct uploads incl. voice notes, offline autosave + upload queue + conflict resolution, submit / return-for-revision, printable report | **Done** |
| 4 Technical Agent | Durable agent task queue; Technical Agent analysis of the submitted inspection snapshot (text + photos) with output checked against the inspection; deterministic design calculators (cameras, recorder channels, storage + HDD/RAID options, switch ports, PoE budget, long copper runs, UPS); technical BOM without prices, labelled by source; supervisor design inputs & BOM editing; checklist validation; return / re-run | **Done** |
| 5 Pricing & suppliers | Spreadsheet-style item master (inline edit, paste from Excel, CSV export), suppliers, versioned supplier prices with bulk paste, side-by-side comparison, owner-only price selection (incl. explicit “lowest valid price”), append-only price & markup history; quotations keep their own price snapshot | **Done** |
| 6 Quotation Agent | Draft quotation queued on BOM validation; line→item matching (remembered, SKU, AI – confirmed by a person); unit/pack conversion; prices only from the price in use × markup; missing prices block submission; quantity overrides / exclusions / added lines with reasons; owner-direct or escalated discounts; owner-only QUOTATION_APPROVAL; approved quotations immutable; revisions | **Done** |
| 7 Proposal Agent | Templates (fixed text with placeholders / automatic data / AI prose); draft on quotation approval; AI writes facts-only prose (money mentions discarded); owner-only PROPOSAL_RELEASE; deterministic PDF archived in R2 with SHA-256 + DB snapshot; send by email with PDF and private link after release only; client response; AUTHORIZE PROJECT for the project workflow; legacy lead quotes retired | **Done** |
| 8 Multi-agent integration | Coordinator orchestration over agent_tasks/agent_messages, monitoring, notifications | Planned |
| 9 Testing & deployment | Authorization, offline-sync, mobile and production deployment tests | Planned |

---

## 5. External services

| Service | Used for | Needed from you |
|---|---|---|
| Neon PostgreSQL | Database | Project + pooled connection string → `DATABASE_URL` |
| Vercel | Hosting + Cron | Project; env vars. Per-minute cron needs a paid plan – on Hobby use an external scheduler hitting `/api/cron` with `CRON_SECRET` |
| OpenAI API | AI agents | API key from platform.openai.com (a ChatGPT subscription is not API access) |
| Cloudflare R2 | Inspection files, documents (path `assets/{dev\|prod}/mmra/cctv`) | Account ID, access keys, bucket, `R2_ENV` |
| Brevo | All outgoing email (quotations, follow-ups, notifications) | `BREVO_API_KEY`; verified sender `EMAIL_FROM` |
| Twilio or Semaphore / Meta app | SMS and Messenger (existing module) | Optional credentials |

---

## 6. AI operating cost model

Costs depend on your provider's current per-token prices, which change. Enter them in
**AI Agents → AI usage & costs**; every call is then priced and logged per agent, lead, campaign and project.
Estimate:

`monthly cost = Σ over tiers ( input_tokens / 1,000,000 × input_price + output_tokens / 1,000,000 × output_price )`

Assumed workload (edit to your volumes): 60 leads, 400 inbound messages, 120 follow-ups,
40 qualification runs, 15 inspections analysed, 10 quotations, 8 proposals, 30 daily briefings per month.

| Operation | Tier | Tokens in / out per run | Runs / month | Tokens in / out per month |
|---|---|---|---|---|
| Response analysis | Economy | 1,500 / 200 | 400 | 600k / 80k |
| Routine replies + follow-ups | Economy | 2,500 / 300 | 320 | 800k / 96k |
| Marketing summaries | Economy | 3,000 / 500 | 30 | 90k / 15k |
| Lead research | Standard | 3,500 / 500 | 60 | 210k / 30k |
| Introductions | Standard | 2,500 / 350 | 60 | 150k / 21k |
| Coordinator briefing | Standard | 3,000 / 600 | 30 | 90k / 18k |
| Qualification | Advanced | 4,000 / 900 | 40 | 160k / 36k |
| Inspection analysis incl. images (P4) | Advanced | 15,000 / 2,500 | 15 | 225k / 38k |
| Technical design (P4) | Advanced | 6,000 / 1,500 | 15 | 90k / 23k |
| Proposal drafting (P7) | Advanced | 8,000 / 3,000 | 8 | 64k / 24k |
| **Totals** | Economy ≈ 1.49M / 0.19M · Standard ≈ 0.45M / 0.07M · Advanced ≈ 0.54M / 0.12M | | | |

Cost controls built in: tier per purpose, per-agent model override, monthly budget guard (agents stop
calling AI when reached), cached research, re-qualification only after new customer messages, no AI for
arithmetic, pricing, quantities, validation or status changes.

---

## 7. Phase 2 notes

- **Requirements vs measurements:** project requirements are what the client *stated*. The Sales Agent may only record stated facts; unknowns stay empty and are listed as missing. Physical measurements come from the Phase 3 inspection and are stored separately.
- **Archiving:** clients, contacts, projects and leads are soft-deleted (`deleted_at`) and restorable. Clients with authorized/in-progress projects, projects that are authorized/in progress, and leads in approval stages cannot be archived.
- **Assignments** notify the assigned technician / sales owner in-app (targeted notifications) and are audited.
- Migration `0001_phase2_crm_projects` is additive (new `client_activities` table and nullable/defaulted columns) – safe on existing data.

## 7b. Phase 3 notes – site inspections

- **One document, normalized storage.** The editor works on a single JSON document (validated by zod in `src/lib/inspections/model.ts`, shared by browser and server). Saving writes it into the normalized tables in one transaction. Child rows use ids generated on the device so offline edits keep stable identities.
- **Optimistic concurrency.** `site_inspections.version` increments on every save. A save based on an older version returns HTTP 409 with the server copy – nothing is overwritten. The user chooses “keep mine” (forced save, recorded as a CONFLICT note and `inspection.force_save` audit entry) or “use server” (the device copy is downloaded as a JSON file first).
- **Offline.** Every change is written to IndexedDB immediately and synced after a short pause; the status bar shows saved / pending / offline / conflict / error. Files are stored on the device and uploaded directly to R2 through short-lived signed URLs, then confirmed by a HEAD check of size; they leave the device only after confirmation. A service worker (`public/sw.js`) caches build assets and inspection pages so an inspection opened before can be reopened without signal; the sign-in page clears cached pages for shared devices.
- **No invented data.** All lengths, wattages and bitrates are entered by people. Sketch lengths are labelled “≈” and are never treated as measurements. Each area and cable row records its measurement source. Calculations (cable totals, purchase rounding, storage TB, bandwidth, UPS VA, battery Wh/Ah) show their formulas; constants (roll lengths, waste %, power factor, inverter efficiency, headroom, battery voltage) are set in Settings → Inspections.
- **Statuses.** Draft → In progress (first save) → Submitted (deterministic completeness check, immutable snapshot in `inspection_submissions`) → Returned for revision (Technical Supervisor, with instructions) → editable again. *AI analysis*, *For technical validation* and *Validated* are reserved for Phase 4; nothing in Phase 3 can validate an inspection.
- **Access.** Technicians see and edit only inspections assigned to them, and may start inspections only on projects assigned to them. Inspection screens and the report contain no pricing.
- **Files.** Stored under `assets/{dev|prod}/mmra/cctv/projects/<project code>/inspections/<inspection code>/{photos|videos|documents|voice-notes}/`. Downloads go through a permission-checked redirect to a 5-minute signed URL; removal is a soft delete (object kept for audit).
- **Project link.** Starting an inspection moves a project in *Planning* to *Site Inspection*. The dashboard KPI now counts inspection records that are not yet validated.
- Migration `0002_phase3_site_inspections` only adds tables – safe on existing data.

## 7c. Phase 4 notes – technical assessment

- **Trigger.** Submitting an inspection queues a `TECHNICAL_ANALYSIS` task in `agent_tasks` (setting “queue automatically”, on by default). The scheduler tick (worker or `/api/cron`) processes queued tasks first – even without an AI key – with retries and exponential backoff; stale locks are recovered after 15 minutes. Supervisors can also “Run analysis now”.
- **Input.** The analysis always uses the immutable submission snapshot, so later edits never change a report silently. Inspection: Submitted → AI analysis → For technical validation → Validated. Project moves to Technical Design.
- **Calculations (code, not AI)** – `src/lib/technical/calc.ts`: design camera count (with mismatch warnings), recorder channels (+ expansion % when the client wants an expandable system) rounded to standard sizes, storage with overhead and HDD options per RAID level, switch ports and PoE budget (needs the camera datasheet wattage), copper runs over the limit, work at height, outdoor housings, UPS/battery. Standard sizes are in Settings → Technical design.
- **AI draft.** The Technical Agent receives the snapshot, the calculations and up to N photos (short-lived R2 links). It returns findings per area, camera recommendations, photo observations, risks, missing information and BOM suggestions *only* for non-calculated categories (mounts, junction boxes, racks, accessories), each with a basis. Findings for unknown areas, observations for photos that were not sent and suggestions in calculated categories are discarded and listed. If AI is not configured, inactive or fails, the report is produced from calculations only and says so.
- **BOM.** Quantities and specifications only. Each line shows its source: technician data, calculated, AI suggestion – verify, or supervisor; edited lines are flagged and survive recalculation. Optimistic versioning prevents two reviewers overwriting each other.
- **Validation.** Requires `technical.validate` and a completed six-item checklist. It freezes a BOM snapshot in `technical_validations`, sets the inspection to Validated, notifies the owner/admin that the project is ready for quotation, and sends a handoff message to the Quotation Agent (Phase 6). Return-to-technician supersedes the draft and reopens the inspection; re-run creates a new revision.
- Migration `0003_phase4_technical_assessment` only adds tables.

## 7d. Phase 5 notes – pricing & suppliers

- **Price in use.** `products.supplier_cost` is the effective unit cost the pricing engine reads. It changes only through an owner action (`pricing.manage`): editing the standard cost of an item priced at standard cost, choosing a supplier price, “use lowest valid price for ticked items”, or updating the supplier price an item already uses. Every change writes `item_price_history` (who, when, old → new, why).
- **Supplier prices** (`suppliers.manage`) never change an item's price by themselves. A changed price archives the previous row. If a price that an item uses is changed by someone without `pricing.manage`, withdrawn, or its supplier is archived, the item is flagged *needs re-selection* and keeps its old price until the owner decides.
- **Validity.** Quotes past their “valid until” date (company timezone) are shown as expired, are skipped by “lowest valid price”, and need confirmation before being chosen on the item page.
- **Grid.** Paste order: SKU · Name · Category · Brand · Unit · Standard cost · Notes · Specifications. Only changed rows are saved, in one transaction; SKUs are unique (case-insensitive).
- **Snapshots.** Quotation lines store unit cost and price at creation, so later price changes never alter issued quotations (test-covered).
- **Migration** `0004_phase5_pricing_suppliers` adds the tables and converts existing products: each distinct supplier name becomes a supplier with a price; approved costs stay in use (as the supplier price, or as standard cost when no supplier was named); unapproved costs are kept as supplier prices but not selected.
- The old Products & Pricing page (`/cctv/catalog`) redirects to Items; markups moved to Pricing → Markup rules.

## 7e. Phase 6 notes – quotations

- **Trigger.** Validating a technical report queues `QUOTATION_PREP`; the Quotation Agent creates a draft (project → Quotation). Owner/Admin can also generate one from the technical report or the Quotations page.
- **Matching.** 1) remembered human-confirmed matches (key = BOM category + description) are applied as confirmed; 2) a SKU mentioned in the BOM line and 3) AI suggestions (chosen only from catalog items of compatible categories; anything else is discarded) are applied but must be confirmed. Unmatched lines stay *unmapped*.
- **Quantities.** BOM quantities are converted to the item's selling unit (pc/unit treated alike; metres → boxes via the item's pack size, rounded up). If units cannot be converted the line is *unit mismatch*. Overrides, exclusions and added lines require a reason that the owner sees.
- **Prices.** Unit price = item price in use × (1 + category markup). Installation = (cameras × per-camera cost + measured cable m × per-metre cost + mobilization) × (1 + INSTALLATION markup). A line without a price in use or markup is *missing price* – never estimated. Submission is blocked while any line is unmapped, unconfirmed, mismatched or missing a price, while settings are missing, or while a discount request is pending.
- **Discounts.** The owner applies directly; others create an owner-only `DISCOUNT` approval that is applied when approved. Margin below the configured minimum is a warning on the quotation and in the approval.
- **Approval.** `QUOTATION_APPROVAL` is owner-only. Approve → status Approved, valid-until set, earlier approved quotation for the project superseded, handoff message to the Proposal Agent. Revision requested → editable again. Rejected → start a new revision (uses the latest validated technical report, remembered matches and current prices; terms and discount carried over).
- **Visibility.** Unit costs, markups, cost and margin are shown only to `pricing.view` (Owner, Admin); Sales sees selling prices.
- Migration `0005_phase6_quotations` only adds tables/columns.

## 7f. Phase 7 notes – client proposals

- **Trigger.** Owner approval of a quotation queues `PROPOSAL_PREP`; the Proposal Agent drafts from the default template (project → Proposal). Owner/Admin/Sales with `proposals.manage` can also prepare one from the quotation.
- **Sections.** TEXT (placeholders such as `{{client.contact}}`, `{{project.location}}`, `{{quotation.total}}`; empty values stay visible and block release), AUTO (site assessment, scope, price table, terms – from approved data only), AI (executive summary, proposed solution – facts-only; any text mentioning money is discarded; AI unavailable → “to be written”). `[[TO BE WRITTEN]]` marks text a person must supply (default “Why us” section – no invented credentials).
- **Release.** Submission requires all sections complete, a recipient email, a cover email and the quotation still Approved and unexpired. `PROPOSAL_RELEASE` is owner-only. Approval freezes a JSON snapshot, renders the PDF (pdfkit, fixed document dates → identical bytes for the same snapshot), stores SHA-256 and, when R2 is configured, archives it under `projects/<code>/proposals/<number>-r<rev>.pdf`.
- **Sending.** Only after release, by a person (`proposals.manage` or `communications.send`): opt-out check, PDF regenerated and verified against the archived hash (refuses to send on mismatch), email with PDF attachment + private link `/p/<token>` (visible only once sent; marks first view). Logged in `messages`, project history and audit log.
- **Response & activation.** Recording “accepted” (with a note) sets the project's contract value, moves it to Awaiting Authorization and creates an owner-only `PROJECT_ACTIVATION` approval that can only be completed with AUTHORIZE PROJECT on the project page (start date + duration → In progress + standard installation tasks).
- **Legacy.** The lead-based quote generator and its scheduler batch are retired; existing legacy quotes remain readable.
- Migration `0006_phase7_client_proposals` only adds tables. New dependency: `pdfkit`.

## 8. Changes to rules from the first implementation (please confirm)

| Area | Before | Now | Reason |
|---|---|---|---|
| Supplier prices | Admin entered, owner approved each price | Only the owner edits prices; a saved price applies to new quotations immediately; issued quotations keep their snapshot | Spec §5A: no extra approval when the owner updates prices |
| Quotation sending | Owner **or admin** could approve | **Owner only** | Spec §3D: owner approves the final quotation |
| Project record | Created only by AUTHORIZE PROJECT | Created at Step 2 (from a lead or directly). AUTHORIZE PROJECT now **activates** it (status In Progress); execution still impossible without it | Spec §6 Step 2 + existing activation rule kept |
| Roles | OWNER / ADMIN / STAFF | OWNER, ADMIN, TECHNICAL_SUPERVISOR, TECHNICIAN, SALES, AGENT_SERVICE (users can hold several) | Spec §9 |
| Database | SQLite file | PostgreSQL (Neon); no data migration needed (no data had been entered) | Spec §1 |
| AI default | Anthropic | OpenAI (Anthropic still selectable) | Spec §1 |
