# MMRA IT Solutions – AI Workforce

AI CEO · CCTV Department · **AI Sales & Marketing Department**

A Next.js 16 web app on PostgreSQL (Neon) plus a background scheduler. The AI employees work on real records in a local
database, call a real AI provider, and send through real email, SMS and Facebook integrations once
you configure them. There are no sample leads, made-up prices or simulated results.

---

## 1. Requirements

- Node.js 20.9+ (22 LTS recommended)
- PostgreSQL: a **Neon** project for staging/production. For local development you can skip it: `pglite://` runs an embedded PostgreSQL inside the app.
- An **OpenAI API key** (platform.openai.com). A ChatGPT subscription is not API access.
- A **Brevo** API key for email (sender `EMAIL_FROM` verified in Brevo)
- **Cloudflare R2** bucket with the path `assets/{dev|prod}/mmra/cctv`
- Optional: Twilio/Semaphore for SMS, a Meta app for Messenger

## 2. Install & first run

```bash
npm install
copy .env.example .env        # macOS/Linux: cp .env.example .env
# edit .env – DATABASE_URL, SESSION_SECRET, OWNER_EMAIL, OWNER_PASSWORD (10+ chars), OPENAI_API_KEY
npm run setup                 # applies migrations, creates roles/permissions, owner account, AI agents
npm run dev                   # http://localhost:3000
npm run worker                # optional locally: runs the AI agents every minute
npm test                      # automated tests (embedded PostgreSQL, no setup needed)
```

Local database without Neon: set `DATABASE_URL="pglite://./data/pglite"`.

**Deploying to Vercel:** add the same environment variables (Neon *pooled* connection string), run
`npm run setup` once against Neon from your machine, then deploy. `vercel.json` schedules `/api/cron`
every minute (Vercel sends `Authorization: Bearer CRON_SECRET`). Per-minute cron needs a paid Vercel plan.
On Hobby, point any external scheduler at `GET /api/cron` with that header instead.

**Forgot a password?** `npm run user:reset-password -- user@mmra.ph "NewPassword123"` (signs that user out everywhere).

**Schema changes:** edit `src/db/schema.ts` → `npm run db:generate` → review the SQL in `/drizzle` → `npm run db:migrate`.

See **docs/ARCHITECTURE.md** for the architecture, entity relationships, agent flow, phase plan and AI cost model.

## 3. Before the AI can sell: owner setup checklist

1. **Settings → Company**: name, address, phone, email and TIN. These appear on quotations.
2. **Company Knowledge**: edit and **approve** the entries. Agents may only tell customers what is
   approved here.
3. **Pricing & Suppliers → Items & prices** (owner): add items with real supplier costs and set a markup % for each category you use and for INSTALLATION. A saved price applies to new quotations immediately; issued quotations keep their original prices.
4. **Settings → Pricing**: VAT %, installation cost per camera, cabling cost per meter, mobilization
   cost, minimum margin, quotation validity, default payment and warranty terms.
   *Proposal generation refuses to run until all of these are set.*
5. **Settings → AI providers & costs**: models per tier and which tier each kind of work uses. Enter
   model prices in **AI Costs** so spending is calculated.
6. **Settings → Communications**: enable channels, set the approval rule per channel (Always / First
   contact / Never), auto-replies, daily limits, quiet hours, follow-up intervals and maximum attempts.
7. **AI Employees**: review each agent's instructions, permissions, tools, model tier and working
   schedule.

## 4. Channel integrations

| Channel | .env | Inbound |
|---|---|---|
| Email (Brevo) | `EMAIL_DRIVER='brevo'`, `BREVO_API_KEY`, `EMAIL_FROM` (sender must be verified in Brevo). `EMAIL_DRIVER='smtp'` + `SMTP_*` is still supported | Customer replies by email: use **Log a customer response** on the lead page (inbound mailbox polling is not included) |
| SMS – Twilio | `SMS_PROVIDER=twilio`, `TWILIO_*` | Twilio number → "A message comes in" → `POST {APP_URL}/api/webhooks/sms` |
| SMS – Semaphore (PH) | `SMS_PROVIDER=semaphore`, `SEMAPHORE_*` | Outbound only |
| Facebook Messenger | `FB_PAGE_ID`, `FB_PAGE_ACCESS_TOKEN`, `FB_APP_SECRET`, `FB_VERIFY_TOKEN` | Meta app webhook → `{APP_URL}/api/webhooks/messenger` (subscribe to `messages`) |
| Facebook Page posts | same as above (token needs `pages_manage_posts`) | — |
| Website chat | built-in | Add `<script src="{APP_URL}/chat-widget.js" defer></script>` to your website |
| Website inquiry form | built-in | `{APP_URL}/inquiry` (add `?c=CAMPAIGNCODE` for campaign attribution) |

Webhooks need a public HTTPS `APP_URL`, either a deployed server or a tunnel.

**File storage (Cloudflare R2):** set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` and `R2_ENV` (`dev` or `prod`). Every file is stored under `assets/{dev|prod}/mmra/cctv/…`; the app cannot write outside that path. Settings → Company shows the active email driver and storage path.

**R2 CORS (needed for inspection uploads from phones):** inspection files are uploaded by the browser directly to R2. In Cloudflare → R2 → your bucket → Settings → CORS policy, allow your app origin(s):

```json
[{ "AllowedOrigins": ["https://your-app.vercel.app", "http://localhost:3000"], "AllowedMethods": ["PUT", "GET", "HEAD"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
```

Without it, files stay queued on the device with a “network error” message until CORS is fixed – nothing is lost.

## 5. How the sales workflow runs

1. **Identify**: leads come in from the inquiry form, website chat, Messenger, SMS and email, or are
   entered by staff (manual, referral, directory, authorized research, or a CSV import with a source
   attestation). The Lead Research Agent can write a *prospecting plan* but never invents companies or
   contacts.
2. **Register** in the CRM, with duplicate detection by email, phone, Messenger ID or chat session.
3. **Research**: the Lead Research Agent reads the CRM record plus the prospect's own website
   homepage. It respects robots.txt and caches results per domain for 30 days.
4. **Introduce**: the Sales Development Agent drafts a personalized introduction.
5. **Contact**: the message goes through the authorization rules (see §6).
6. **Analyze responses**: an economy-tier model classifies each reply as interest, question,
   decline, opt-out or complaint.
7. **Qualify**: the Lead Qualification Agent (advanced tier) scores need, budget, authority and
   timeline from evidence in the conversation and fills in the CCTV requirements.
8. **Gather requirements**: missing details are asked for, or set as tasks.
9–10. **Technical design & quotation**: the Sales Proposal Agent asks the CCTV Solutions Engineer for
   a design. The engineer may only pick products from the approved catalog. The **pricing engine**
   (not AI) calculates the bill of materials, costs, selling price, VAT, gross profit and margin.
11. **Send**: sending a proposal needs approval. The customer gets a signed link showing selling
    prices only, never costs or margins.
12. **Follow-ups**: proposal reminders and no-response follow-ups run at configurable intervals up to
    a maximum number of attempts. They stop on a reply, a decline, an opt-out, or once the deal
    reaches owner approval.
13. **Negotiation**: record the customer's accept/decline on the proposal.
14. **APPROVAL 1 – Sales deal**: the owner sees customer details, requirements, the technical
    proposal, equipment list, costs, selling price, margin, proposed terms and the full communication
    history, then chooses **Approve / Reject / Request revisions**.
15. **APPROVAL 2 – Project activation**: approving the deal only prepares a **project handoff**. The
    CCTV project is created, and the CCTV Project Workforce activated, only when the owner types and
    clicks **AUTHORIZE PROJECT** on the handoff page.

Pipeline stages that only the approval workflow can set (shown with a lock on the Kanban board):
Proposal Sent, Awaiting Owner Approval, Deal Approved, Project Awaiting Authorization,
Project Activated, Won.

## 6. Communication safeguards (built in)

- Every lead records a **contact permission basis**: Inbound, Opted-in, Referral introduction,
  Published business contact (email only), or None (no contact).
- SMS requires inbound contact or an opt-in. Messenger replies are only sent inside Facebook's
  24-hour window. Campaign messages go only to opted-in or inbound contacts.
- Opt-outs: STOP/UNSUBSCRIBE keywords, signed unsubscribe links, a `List-Unsubscribe` header,
  "please don't contact me" detection, and manual entries. Automated follow-ups are cancelled
  immediately.
- No duplicate messages: identical content to the same lead and channel is never sent twice.
- Approval rules per channel, daily limits and quiet hours apply to automated sending.
- Every decision is written to **Execution Logs**.

Review these settings against the Philippine Data Privacy Act and each platform's messaging policies
for your own use case.

## 7. Cost optimization

All AI calls go through `src/lib/ai/provider.ts`. Economy models handle classification, routine
replies, follow-ups and summaries. Advanced models handle qualification, technical proposals and
negotiation. Usage is recorded per agent, purpose, lead, campaign, proposal and project, with an
optional monthly budget guard. Duplicate work is avoided: research is cached and run once per lead,
qualification only re-runs after new customer messages, and summaries are only written when there
was activity.

## 8. Roles

| Role | Can |
|---|---|
| Super Admin / Owner | Everything, including quotation and proposal release, discounts, sales deals, **AUTHORIZE PROJECT**, pricing and suppliers, users, settings and the audit log |
| Admin | Projects, leads, inspections records, operational approvals (outbound messages, campaigns), view prices |
| Technical Supervisor | Review and validate inspections and technical designs; no pricing |
| Sales | Leads, clients, client communications, view quotations |
| Technician | Assigned projects and inspections only; **never sees prices** |
| Agent Service | Service identity for AI workflows; cannot decide approvals |

Users can hold several roles (Settings → Users & roles). Access is checked on the server for every page and action.

## 9. Folder overview

```
drizzle.config.ts, next.config.ts, package.json, .env.example
public/chat-widget.js                      website chat widget
scripts/migrate.ts, seed.ts, worker.ts     migrations, setup, background scheduler
src/db/ + drizzle/                          PostgreSQL schema, client and SQL migrations
docs/ARCHITECTURE.md                       architecture, ER diagram, agent flow, phases, AI costs
tests/                                     automated tests (embedded PostgreSQL)
src/components/ui, src/components/shell    shadcn/ui components, sidebar, header
src/lib/ai/                                centralized AI provider + cost tracking
src/lib/agents/                            AI workforce definitions, permissions, schedules
src/lib/comms/                             email/SMS/Messenger transports, policy engine, opt-outs
src/lib/cctv/                              pricing engine, Solutions Engineer, project planning
src/lib/sales/                             CRM, research, outreach, qualification, follow-ups,
                                           proposals, deals/handoff, campaigns, analytics
src/lib/scheduler/                         scheduling engine
src/app/(app)/                             authenticated UI (dashboard, sales, CCTV, workforce, settings)
src/app/api/                               website chat, Messenger & SMS webhooks, cron trigger
src/app/inquiry, src/app/q, src/app/unsubscribe   public pages
```
