/**
 * MMRA IT Solutions – AI CCTV Operations Platform
 * PostgreSQL schema (Neon) – Drizzle ORM.
 *
 * Phase 1 groups
 *   USER MANAGEMENT   users, roles, permissions, role_permissions, user_roles, sessions, rate_limits
 *   CRM & PROJECTS    clients, client_contacts, client_activities, leads, lead_activities, projects, project_activities
 *   SYSTEM CONTROL    approvals, notifications, audit_logs, system_settings, reports, tasks
 *   SITE INSPECTIONS  site_inspections, inspection_areas, inspection_drawings, camera_locations,
 *                     cable_measurements, inspection_equipment, power_assessments,
 *                     inspection_attachments, inspection_notes, inspection_submissions   (Phase 3)
 *   TECHNICAL         technical_reports, technical_bom_items, technical_validations   (Phase 4)
 *   PRICING           products (item master), pricing_rules, suppliers, supplier_prices, item_price_history (Phase 5)
 *   QUOTATIONS        quotations, quotation_items, quotation_item_mappings   (Phase 6)
 *   PROPOSALS         proposal_templates, client_proposals   (Phase 7; legacy lead-based `proposals` retired)
 *   AI AGENTS         ai_agents, agent_tasks, agent_executions, agent_messages, agent_usage_logs,
 *                     model_prices, research_cache
 * Carried over from the Sales & Marketing module (refactored in later phases)
 *   messages, opt_outs, follow_ups, campaigns, knowledge_entries,
 *   products + pricing_rules       → replaced by items / suppliers / supplier_prices in Phase 5
 *   proposals + proposal_items     → split into quotations / proposals in Phases 6–7
 *   project_handoffs
 *
 * Conventions: UUID primary keys, timestamptz created_at / updated_at, soft delete (deleted_at)
 * on business records, numeric(14,2) for money (mapped to JS numbers), JSON stored as text
 * and validated in the service layer. Allowed enum values live in src/lib/constants.ts.
 */
import { relations, sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const deletedAt = () => timestamp("deleted_at", { withTimezone: true });
const ts = (name: string) => timestamp(name, { withTimezone: true });
const money = (name: string) => numeric(name, { precision: 14, scale: 2, mode: "number" });
const qty = (name: string) => numeric(name, { precision: 14, scale: 3, mode: "number" });
const pctCol = (name: string) => numeric(name, { precision: 7, scale: 2, mode: "number" });

// ───────────────────────────── USER MANAGEMENT ─────────────────────────────

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  lastLoginAt: ts("last_login_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: deletedAt(),
});

export const roles = pgTable("roles", {
  id: id(),
  key: text("key").notNull().unique(), // OWNER | ADMIN | TECHNICAL_SUPERVISOR | TECHNICIAN | SALES | AGENT_SERVICE
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  rank: integer("rank").notNull().default(0), // higher = more authority (used for display only)
  isSystem: boolean("is_system").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const permissions = pgTable("permissions", {
  id: id(),
  key: text("key").notNull().unique(), // e.g. "pricing.view"
  description: text("description").notNull().default(""),
  createdAt: createdAt(),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
    permissionId: uuid("permission_id").notNull().references(() => permissions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })],
);

export const userRoles = pgTable(
  "user_roles",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] })],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    ip: text("ip").notNull().default(""),
    userAgent: text("user_agent").notNull().default(""),
    expiresAt: ts("expires_at").notNull(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    revokedAt: ts("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** Fixed-window rate limiter usable from serverless functions. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStart: ts("window_start").notNull().defaultNow(),
});

// ───────────────────────────── SYSTEM CONTROL ─────────────────────────────

export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(), // JSON
  updatedAt: updatedAt(),
});

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    level: text("level").notNull().default("INFO"), // INFO | IMPORTANT | URGENT
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    /** Optional targeting – null means everyone with access. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    roleKey: text("role_key"),
    readAt: ts("read_at"),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_read_idx").on(t.readAt), index("notifications_created_idx").on(t.createdAt)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    actorType: text("actor_type").notNull(), // USER | AGENT | SYSTEM | PUBLIC
    actorId: text("actor_id"), // user id, agent key, or null
    actorLabel: text("actor_label").notNull().default(""),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    projectId: uuid("project_id"),
    detail: text("detail").notNull().default(""), // JSON or text
    ip: text("ip").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_created_idx").on(t.createdAt),
    index("audit_entity_idx").on(t.entityType, t.entityId),
    index("audit_project_idx").on(t.projectId),
  ],
);

export const reports = pgTable(
  "reports",
  {
    id: id(),
    kind: text("kind").notNull(), // CEO_BRIEFING | SALES_SUMMARY | PROSPECTING_PLAN
    title: text("title").notNull(),
    content: text("content").notNull(),
    agentKey: text("agent_key"),
    createdAt: createdAt(),
  },
  (t) => [index("reports_kind_idx").on(t.kind, t.createdAt)],
);

// ───────────────────────────── AI AGENTS ─────────────────────────────

export const aiAgents = pgTable("ai_agents", {
  id: id(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  department: text("department").notNull(), // CORE | EXECUTIVE | CCTV | CCTV_PROJECT | SALES
  role: text("role").notNull(),
  instructions: text("instructions").notNull(),
  permissions: text("permissions").notNull().default("[]"),
  tools: text("tools").notNull().default("[]"),
  modelTier: text("model_tier").notNull().default("STANDARD"), // ECONOMY | STANDARD | ADVANCED
  /** Optional per-agent model override (e.g. "gpt-4.1-mini"); null = use the tier mapping. */
  model: text("model"),
  supervisorKey: text("supervisor_key"),
  active: boolean("active").notNull().default(true),
  scheduleEnabled: boolean("schedule_enabled").notNull().default(false),
  runEveryMinutes: integer("run_every_minutes").notNull().default(60),
  workingDays: text("working_days").notNull().default("[1,2,3,4,5,6]"),
  workStart: text("work_start").notNull().default("08:00"),
  workEnd: text("work_end").notNull().default("18:00"),
  batchSize: integer("batch_size").notNull().default(10),
  maxRetries: integer("max_retries").notNull().default(2),
  lastRunAt: ts("last_run_at"),
  lastStatus: text("last_status"),
  nextRunAt: ts("next_run_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Background job queue – lengthy or retryable agent work. */
export const agentTasks = pgTable(
  "agent_tasks",
  {
    id: id(),
    agentKey: text("agent_key").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("QUEUED"), // QUEUED | RUNNING | SUCCEEDED | FAILED | CANCELLED | WAITING_HUMAN
    priority: integer("priority").notNull().default(5),
    payload: text("payload").notNull().default("{}"),
    result: text("result"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: ts("run_after").notNull().defaultNow(),
    lockedAt: ts("locked_at"),
    projectId: uuid("project_id"),
    leadId: uuid("lead_id"),
    parentTaskId: uuid("parent_task_id"),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: ts("completed_at"),
  },
  (t) => [index("agent_tasks_queue_idx").on(t.status, t.runAfter, t.priority), index("agent_tasks_project_idx").on(t.projectId)],
);

/** One row per agent run / automated action (the execution log). */
export const agentExecutions = pgTable(
  "agent_executions",
  {
    id: id(),
    agentKey: text("agent_key"),
    taskId: uuid("task_id"),
    action: text("action").notNull(),
    status: text("status").notNull(), // SUCCESS | FAILED | SKIPPED | BLOCKED
    detail: text("detail").notNull().default(""),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    durationMs: integer("duration_ms"),
    createdAt: createdAt(),
  },
  (t) => [
    index("agent_exec_created_idx").on(t.createdAt),
    index("agent_exec_entity_idx").on(t.entityType, t.entityId),
    index("agent_exec_agent_idx").on(t.agentKey, t.createdAt),
  ],
);

/** Structured handoffs between agents (Coordinator ⇄ specialists). */
export const agentMessages = pgTable(
  "agent_messages",
  {
    id: id(),
    fromAgentKey: text("from_agent_key").notNull(),
    toAgentKey: text("to_agent_key").notNull(),
    taskId: uuid("task_id"),
    projectId: uuid("project_id"),
    kind: text("kind").notNull().default("HANDOFF"), // HANDOFF | REQUEST_INFO | RESULT | ESCALATION
    content: text("content").notNull(), // JSON
    createdAt: createdAt(),
  },
  (t) => [index("agent_messages_project_idx").on(t.projectId, t.createdAt)],
);

export const agentUsageLogs = pgTable(
  "agent_usage_logs",
  {
    id: id(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    tier: text("tier").notNull(),
    purpose: text("purpose").notNull(),
    agentKey: text("agent_key"),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    cost: doublePrecision("cost").notNull().default(0),
    priced: boolean("priced").notNull().default(false),
    leadId: uuid("lead_id"),
    campaignId: uuid("campaign_id"),
    proposalId: uuid("proposal_id"),
    projectId: uuid("project_id"),
    taskId: uuid("task_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("usage_created_idx").on(t.createdAt),
    index("usage_lead_idx").on(t.leadId),
    index("usage_campaign_idx").on(t.campaignId),
    index("usage_project_idx").on(t.projectId),
  ],
);

export const modelPrices = pgTable("model_prices", {
  model: text("model").primaryKey(),
  inputPerMTok: doublePrecision("input_per_mtok").notNull(),
  outputPerMTok: doublePrecision("output_per_mtok").notNull(),
  updatedAt: updatedAt(),
});

export const researchCache = pgTable("research_cache", {
  key: text("key").primaryKey(),
  content: text("content").notNull(),
  createdAt: createdAt(),
});

// ───────────────────────────── CRM ─────────────────────────────

export const clients = pgTable(
  "clients",
  {
    id: id(),
    name: text("name").notNull(),
    establishmentType: text("establishment_type").notNull().default(""), // school, warehouse, office…
    industry: text("industry").notNull().default(""),
    phone: text("phone").notNull().default(""),
    email: text("email").notNull().default(""),
    tin: text("tin").notNull().default(""),
    website: text("website").notNull().default(""),
    address: text("address").notNull().default(""),
    city: text("city").notNull().default(""),
    size: text("size").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("clients_name_idx").on(t.name)],
);

export const clientContacts = pgTable(
  "client_contacts",
  {
    id: id(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    fullName: text("full_name").notNull(),
    position: text("position").notNull().default(""),
    email: text("email").notNull().default(""),
    phone: text("phone").notNull().default(""),
    messengerPsid: text("messenger_psid").unique(),
    webChatSession: text("web_chat_session").unique(),
    isPrimary: boolean("is_primary").notNull().default(false),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("contacts_client_idx").on(t.clientId), index("contacts_email_idx").on(t.email), index("contacts_phone_idx").on(t.phone)],
);

/** Client communication & account history (notes, calls, meetings, system events). */
export const clientActivities = pgTable(
  "client_activities",
  {
    id: id(),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // NOTE | CALL | MEETING | EMAIL | SYSTEM
    content: text("content").notNull(),
    actorType: text("actor_type").notNull().default("USER"),
    actorId: text("actor_id"),
    actorLabel: text("actor_label").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("client_activities_idx").on(t.clientId, t.createdAt)],
);

export const leads = pgTable(
  "leads",
  {
    id: id(),
    title: text("title").notNull(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    contactId: uuid("contact_id").references(() => clientContacts.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    sourceDetail: text("source_detail").notNull().default(""),
    contactPermission: text("contact_permission").notNull().default("NONE"),
    permissionEvidence: text("permission_evidence").notNull().default(""),
    doNotContact: boolean("do_not_contact").notNull().default(false),
    stage: text("stage").notNull().default("NEW_LEAD"),
    stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
    priority: text("priority").notNull().default("MEDIUM"),
    score: integer("score").notNull().default(0),
    scoreBreakdown: text("score_breakdown").notNull().default("{}"),
    estimatedValue: money("estimated_value"),
    requirements: text("requirements").notNull().default("{}"),
    requirementsSummary: text("requirements_summary").notNull().default(""),
    research: text("research").notNull().default(""),
    researchedAt: ts("researched_at"),
    qualification: text("qualification").notNull().default(""),
    qualifiedAt: ts("qualified_at"),
    interestLevel: text("interest_level").notNull().default("UNKNOWN"),
    assignedAgentKey: text("assigned_agent_key"),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    lastContactAt: ts("last_contact_at"),
    lastInboundAt: ts("last_inbound_at"),
    nextFollowUpAt: ts("next_follow_up_at"),
    lostReason: text("lost_reason"),
    wonAt: ts("won_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("leads_stage_idx").on(t.stage), index("leads_source_idx").on(t.source), index("leads_created_idx").on(t.createdAt)],
);

export const leadActivities = pgTable(
  "lead_activities",
  {
    id: id(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    content: text("content").notNull(),
    agentKey: text("agent_key"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("lead_activities_lead_idx").on(t.leadId, t.createdAt)],
);

// ───────────────────────────── PROJECTS ─────────────────────────────

/**
 * One record per CCTV project, created at workflow Step 2 (before inspection).
 * Status follows the 12-step workflow; execution (IN_PROGRESS) can only be reached through the
 * owner's AUTHORIZE PROJECT action, which stamps execution_authorized_*.
 */
export const projects = pgTable(
  "projects",
  {
    id: id(),
    code: text("code").notNull().unique(), // PRJ-2026-0001
    name: text("name").notNull(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    leadId: uuid("lead_id").unique().references(() => leads.id, { onDelete: "set null" }),
    category: text("category").notNull().default("CCTV_INSTALLATION"),
    establishmentType: text("establishment_type").notNull().default(""),
    location: text("location").notNull().default(""),
    description: text("description").notNull().default(""),
    requirements: text("requirements").notNull().default("{}"), // structured client requirements (JSON)
    status: text("status").notNull().default("PLANNING"),
    statusChangedAt: ts("status_changed_at").notNull().defaultNow(),
    priority: text("priority").notNull().default("NORMAL"),
    assignedTechnicianId: uuid("assigned_technician_id").references(() => users.id, { onDelete: "set null" }),
    assignedSalesId: uuid("assigned_sales_id").references(() => users.id, { onDelete: "set null" }),
    siteContactId: uuid("site_contact_id").references(() => clientContacts.id, { onDelete: "set null" }),
    requirementsUpdatedAt: ts("requirements_updated_at"),
    handoffId: uuid("handoff_id").unique(),
    contractValue: money("contract_value"),
    startDate: ts("start_date"),
    targetEndDate: ts("target_end_date"),
    plan: text("plan").notNull().default(""),
    executionAuthorizedBy: text("execution_authorized_by"),
    executionAuthorizedAt: ts("execution_authorized_at"),
    completedAt: ts("completed_at"),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("projects_status_idx").on(t.status), index("projects_client_idx").on(t.clientId), index("projects_updated_idx").on(t.updatedAt)],
);

export const projectActivities = pgTable(
  "project_activities",
  {
    id: id(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // STATUS_CHANGE | NOTE | APPROVAL | AGENT | DOCUMENT | ASSIGNMENT | SYSTEM
    content: text("content").notNull(),
    actorType: text("actor_type").notNull().default("SYSTEM"), // USER | AGENT | SYSTEM
    actorId: text("actor_id"),
    actorLabel: text("actor_label").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("project_activities_idx").on(t.projectId, t.createdAt), index("project_activities_created_idx").on(t.createdAt)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("OPEN"),
    priority: text("priority").notNull().default("NORMAL"),
    department: text("department").notNull().default("SALES"),
    assigneeAgentKey: text("assignee_agent_key"),
    assigneeUserId: uuid("assignee_user_id").references(() => users.id, { onDelete: "set null" }),
    assignedToOwner: boolean("assigned_to_owner").notNull().default(false),
    dueAt: ts("due_at"),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    createdBy: text("created_by").notNull().default("system"),
    completedAt: ts("completed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("tasks_status_idx").on(t.status)],
);

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    type: text("type").notNull(),
    status: text("status").notNull().default("PENDING"),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    payload: text("payload").notNull(),
    /** JSON list of supporting documents: [{ label, url }] */
    supportingDocuments: text("supporting_documents").notNull().default("[]"),
    amount: money("amount"),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by").notNull(),
    requestedByType: text("requested_by_type").notNull().default("AGENT"), // AGENT | USER
    decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("approvals_status_idx").on(t.status, t.type), index("approvals_entity_idx").on(t.entityType, t.entityId)],
);

// ───────────────────────────── SITE INSPECTIONS (Phase 3) ─────────────────────────────
// The editable inspection is saved as one document (optimistic concurrency via `version`) and stored
// normalized below so later phases (technical analysis, BOM) can query areas, cables and cameras.
// Every measurement is entered by a person; measurement_source records where it came from.

export const siteInspections = pgTable(
  "site_inspections",
  {
    id: id(),
    code: text("code").notNull().unique(), // INS-2026-0001
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
    inspectionType: text("inspection_type").notNull().default("PHYSICAL"), // PHYSICAL | REMOTE
    inspectionDate: text("inspection_date").notNull().default(""), // YYYY-MM-DD
    category: text("category").notNull().default("NEW_INSTALLATION"),
    status: text("status").notNull().default("DRAFT"),
    statusChangedAt: ts("status_changed_at").notNull().defaultNow(),
    assignedTechnicianId: uuid("assigned_technician_id").references(() => users.id, { onDelete: "set null" }),
    notes: text("notes").notNull().default(""),
    internetAvailable: boolean("internet_available"),
    internetNotes: text("internet_notes").notNull().default(""),
    equipmentLocation: text("equipment_location").notNull().default(""),
    storageProfiles: text("storage_profiles").notNull().default("[]"), // JSON StorageProfile[]
    version: integer("version").notNull().default(1),
    lastSavedById: uuid("last_saved_by_id").references(() => users.id, { onDelete: "set null" }),
    submittedAt: ts("submitted_at"),
    submittedById: uuid("submitted_by_id").references(() => users.id, { onDelete: "set null" }),
    returnedAt: ts("returned_at"),
    returnInstructions: text("return_instructions").notNull().default(""),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("inspections_project_idx").on(t.projectId), index("inspections_status_idx").on(t.status), index("inspections_tech_idx").on(t.assignedTechnicianId)],
);

export const inspectionAreas = pgTable(
  "inspection_areas",
  {
    id: uuid("id").primaryKey(), // generated on the device so offline edits keep stable ids
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    name: text("name").notNull().default(""),
    building: text("building").notNull().default(""),
    floor: text("floor").notNull().default(""),
    areaType: text("area_type").notNull().default("INDOOR"), // INDOOR | OUTDOOR
    lengthM: qty("length_m"),
    widthM: qty("width_m"),
    heightM: qty("height_m"),
    plannedCameras: integer("planned_cameras"),
    description: text("description").notNull().default(""),
    observations: text("observations").notNull().default(""),
    measurementSource: text("measurement_source").notNull().default(""), // TECHNICIAN_MEASURED | FROM_DRAWING | CLIENT_PROVIDED | REMOTE_REPORTED
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("inspection_areas_insp_idx").on(t.inspectionId)],
);

export const inspectionDrawings = pgTable(
  "inspection_drawings",
  {
    id: uuid("id").primaryKey(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("FLOORPLAN"), // FLOORPLAN | ANNOTATION
    title: text("title").notNull().default(""),
    areaId: uuid("area_id").references(() => inspectionAreas.id, { onDelete: "set null" }),
    // Annotations reference the original upload; the image itself is never modified.
    backgroundAttachmentId: uuid("background_attachment_id"),
    width: integer("width").notNull().default(1000),
    height: integer("height").notNull().default(700),
    pxPerMeter: doublePrecision("px_per_meter"),
    data: text("data").notNull().default("[]"), // JSON Shape[]
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("inspection_drawings_insp_idx").on(t.inspectionId)],
);

/** Derived from camera symbols on drawings at every save (read model for Phase 4). */
export const cameraLocations = pgTable(
  "camera_locations",
  {
    id: id(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    drawingId: uuid("drawing_id").notNull().references(() => inspectionDrawings.id, { onDelete: "cascade" }),
    shapeId: text("shape_id").notNull(),
    areaId: uuid("area_id").references(() => inspectionAreas.id, { onDelete: "set null" }),
    label: text("label").notNull().default(""),
    cameraType: text("camera_type").notNull().default(""),
    x: doublePrecision("x").notNull(),
    y: doublePrecision("y").notNull(),
    rotation: doublePrecision("rotation").notNull().default(0),
    fov: doublePrecision("fov"),
    notes: text("notes").notNull().default(""),
  },
  (t) => [index("camera_locations_insp_idx").on(t.inspectionId)],
);

export const cableMeasurements = pgTable(
  "cable_measurements",
  {
    id: uuid("id").primaryKey(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    cameraLabel: text("camera_label").notNull().default(""),
    areaId: uuid("area_id").references(() => inspectionAreas.id, { onDelete: "set null" }),
    startPoint: text("start_point").notNull().default(""),
    destination: text("destination").notNull().default(""),
    cableType: text("cable_type").notNull().default(""),
    measuredM: qty("measured_m"), // horizontal run measured by the technician
    verticalM: qty("vertical_m"),
    serviceLoopM: qty("service_loop_m"),
    additionalM: qty("additional_m"),
    conduitRequired: boolean("conduit_required").notNull().default(false),
    source: text("source").notNull().default(""),
    notes: text("notes").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("cable_measurements_insp_idx").on(t.inspectionId)],
);

export const inspectionEquipment = pgTable(
  "inspection_equipment",
  {
    id: uuid("id").primaryKey(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("PROPOSED"), // EXISTING | PROPOSED
    category: text("category").notNull().default("CAMERA"),
    cameraType: text("camera_type").notNull().default(""),
    resolution: text("resolution").notNull().default(""),
    placement: text("placement").notNull().default(""), // INDOOR | OUTDOOR
    nightVision: boolean("night_vision"),
    poe: boolean("poe"),
    quantity: integer("quantity").notNull().default(1),
    location: text("location").notNull().default(""),
    condition: text("condition").notNull().default(""),
    notes: text("notes").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("inspection_equipment_insp_idx").on(t.inspectionId)],
);

export const powerAssessments = pgTable("power_assessments", {
  inspectionId: uuid("inspection_id").primaryKey().references(() => siteInspections.id, { onDelete: "cascade" }),
  items: text("items").notNull().default("[]"), // JSON PowerItem[] (device, quantity, watts from datasheet)
  backupMinutes: integer("backup_minutes"),
  upsRequired: boolean("ups_required"),
  electricalSupply: text("electrical_supply").notNull().default(""),
  outletAvailability: text("outlet_availability").notNull().default(""),
  distributionNotes: text("distribution_notes").notNull().default(""),
  powerFactor: doublePrecision("power_factor"),
  batteryVoltage: doublePrecision("battery_voltage"),
  updatedAt: updatedAt(),
});

export const inspectionAttachments = pgTable(
  "inspection_attachments",
  {
    id: id(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    areaId: uuid("area_id").references(() => inspectionAreas.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // image | video | pdf | audio
    r2Key: text("r2_key").notNull().unique(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    caption: text("caption").notNull().default(""),
    status: text("status").notNull().default("PENDING"), // PENDING | UPLOADED
    clientRef: text("client_ref"), // device-side queue id, makes retries idempotent
    uploadedById: uuid("uploaded_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index("inspection_attachments_insp_idx").on(t.inspectionId), uniqueIndex("inspection_attachments_ref_idx").on(t.inspectionId, t.clientRef)],
);

/** Append-only notes / review comments on an inspection. */
export const inspectionNotes = pgTable(
  "inspection_notes",
  {
    id: id(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    type: text("type").notNull().default("NOTE"), // NOTE | STATUS | RETURN | SUBMIT | CONFLICT
    content: text("content").notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    authorLabel: text("author_label").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("inspection_notes_insp_idx").on(t.inspectionId)],
);

/** Immutable snapshot of the document at every submission (input for Phase 4 analysis). */
export const inspectionSubmissions = pgTable(
  "inspection_submissions",
  {
    id: id(),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    snapshot: text("snapshot").notNull(),
    submittedById: uuid("submitted_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("inspection_submissions_insp_idx").on(t.inspectionId)],
);

// ───────────────────────────── TECHNICAL ASSESSMENT (Phase 4) ─────────────────────────────
// A technical report is produced from one submitted inspection snapshot: deterministic calculations
// by application code + an AI draft analysis. It contains no prices. Only a human validates it.

export const technicalReports = pgTable(
  "technical_reports",
  {
    id: id(),
    code: text("code").notNull().unique(), // TR-2026-0001
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
    inspectionId: uuid("inspection_id").notNull().references(() => siteInspections.id, { onDelete: "restrict" }),
    submissionId: uuid("submission_id").references(() => inspectionSubmissions.id, { onDelete: "set null" }),
    inspectionVersion: integer("inspection_version").notNull(),
    revision: integer("revision").notNull().default(1),
    status: text("status").notNull().default("GENERATING"), // GENERATING | FOR_VALIDATION | VALIDATED | SUPERSEDED | FAILED
    aiStatus: text("ai_status").notNull().default("PENDING"), // PENDING | COMPLETED | UNAVAILABLE | FAILED
    aiError: text("ai_error").notNull().default(""),
    aiModel: text("ai_model").notNull().default(""),
    aiCost: doublePrecision("ai_cost").notNull().default(0),
    photosAnalyzed: integer("photos_analyzed").notNull().default(0),
    summary: text("summary").notNull().default(""),
    designInputs: text("design_inputs").notNull().default("{}"), // JSON DesignInputs (editable by the supervisor)
    calculations: text("calculations").notNull().default("{}"), // JSON deterministic results
    analysis: text("analysis").notNull().default("{}"), // JSON AI draft (validated against the inspection)
    reviewerNotes: text("reviewer_notes").notNull().default(""),
    version: integer("version").notNull().default(1),
    validatedById: uuid("validated_by_id").references(() => users.id, { onDelete: "set null" }),
    validatedAt: ts("validated_at"),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("technical_reports_inspection_idx").on(t.inspectionId), index("technical_reports_status_idx").on(t.status), index("technical_reports_project_idx").on(t.projectId)],
);

/** Technical Bill of Materials – quantities and specifications only, never prices. */
export const technicalBomItems = pgTable(
  "technical_bom_items",
  {
    id: id(),
    reportId: uuid("report_id").notNull().references(() => technicalReports.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    description: text("description").notNull(),
    specification: text("specification").notNull().default(""),
    quantity: qty("quantity").notNull(),
    unit: text("unit").notNull().default("pc"),
    basis: text("basis").notNull().default(""), // where the quantity comes from
    source: text("source").notNull(), // TECHNICIAN_DATA | CALCULATED | AI_SUGGESTION | SUPERVISOR
    edited: boolean("edited").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("technical_bom_report_idx").on(t.reportId)],
);

/** Every human validation decision, with the checklist and a frozen copy of the BOM. */
export const technicalValidations = pgTable(
  "technical_validations",
  {
    id: id(),
    reportId: uuid("report_id").notNull().references(() => technicalReports.id, { onDelete: "cascade" }),
    decision: text("decision").notNull(), // VALIDATED | RETURNED_TO_TECHNICIAN | RERUN_REQUESTED
    notes: text("notes").notNull().default(""),
    checklist: text("checklist").notNull().default("{}"),
    bomSnapshot: text("bom_snapshot").notNull().default("[]"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userLabel: text("user_label").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("technical_validations_report_idx").on(t.reportId)],
);

// ───────────────────────────── PRICING (interim, replaced in Phase 5) ─────────────────────────────

export const products = pgTable("products", {
  id: id(),
  sku: text("sku").notNull().unique(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  brand: text("brand").notNull().default(""),
  specs: text("specs").notNull().default(""),
  unit: text("unit").notNull().default("pc"),
  supplierName: text("supplier_name").notNull().default(""),
  /** Effective unit cost used by the pricing engine (= the owner-selected supplier price or standard cost). */
  supplierCost: money("supplier_cost"),
  costApproved: boolean("cost_approved").notNull().default(false),
  // Phase 5 item master fields
  standardCost: money("standard_cost"),
  priceSource: text("price_source").notNull().default(""), // "" | STANDARD | SUPPLIER
  selectedSupplierPriceId: uuid("selected_supplier_price_id"),
  selectionOutdated: boolean("selection_outdated").notNull().default(false),
  notes: text("notes").notNull().default(""),
  costApprovedAt: ts("cost_approved_at"),
  costApprovedBy: text("cost_approved_by"),
  /** Pack content for unit conversion, e.g. a "box" containing 305 "m" (Phase 6). */
  packQty: qty("pack_qty"),
  packUnit: text("pack_unit").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: deletedAt(),
});

export const pricingRules = pgTable("pricing_rules", {
  id: id(),
  category: text("category").notNull().unique(),
  markupPct: pctCol("markup_pct").notNull(),
  updatedAt: updatedAt(),
});

// ───────────────────────────── SUPPLIERS & PRICE HISTORY (Phase 5) ─────────────────────────────
// `products` is the item master. Supplier prices are versioned (a change archives the old row);
// item_price_history is append-only. Quotations keep their own price snapshot.

export const suppliers = pgTable(
  "suppliers",
  {
    id: id(),
    name: text("name").notNull(),
    contactPerson: text("contact_person").notNull().default(""),
    phone: text("phone").notNull().default(""),
    email: text("email").notNull().default(""),
    address: text("address").notNull().default(""),
    tin: text("tin").notNull().default(""),
    paymentTerms: text("payment_terms").notNull().default(""),
    leadTimeDays: integer("lead_time_days"),
    notes: text("notes").notNull().default(""),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [uniqueIndex("suppliers_name_lower_idx").on(sql`lower(${t.name})`)],
);

export const supplierPrices = pgTable(
  "supplier_prices",
  {
    id: id(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id, { onDelete: "cascade" }),
    unitCost: money("unit_cost").notNull(),
    currency: text("currency").notNull().default("PHP"),
    minQty: qty("min_qty"),
    leadTimeDays: integer("lead_time_days"),
    validUntil: text("valid_until").notNull().default(""), // YYYY-MM-DD, "" = open
    quoteRef: text("quote_ref").notNull().default(""),
    notes: text("notes").notNull().default(""),
    status: text("status").notNull().default("ACTIVE"), // ACTIVE | ARCHIVED
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    index("supplier_prices_product_idx").on(t.productId),
    index("supplier_prices_supplier_idx").on(t.supplierId),
    uniqueIndex("supplier_prices_active_idx").on(t.productId, t.supplierId).where(sql`${t.status} = 'ACTIVE'`),
  ],
);

export const itemPriceHistory = pgTable(
  "item_price_history",
  {
    id: id(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    category: text("category"), // for markup changes
    kind: text("kind").notNull(), // STANDARD_COST | SUPPLIER_PRICE | SELECTION | EFFECTIVE_COST | MARKUP
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    oldValue: money("old_value"),
    newValue: money("new_value"),
    detail: text("detail").notNull().default(""),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userLabel: text("user_label").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("item_price_history_product_idx").on(t.productId, t.createdAt)],
);

// ───────────────────────────── QUOTATIONS (Phase 6) ─────────────────────────────
// A quotation prices a *validated* technical BOM with the owner-maintained item prices.
// Lines are value snapshots; an approved quotation is immutable.

export const quotations = pgTable(
  "quotations",
  {
    id: id(),
    number: text("number").notNull().unique(), // QT-2026-0001
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
    technicalReportId: uuid("technical_report_id").notNull().references(() => technicalReports.id, { onDelete: "restrict" }),
    revision: integer("revision").notNull().default(1),
    status: text("status").notNull().default("DRAFT"), // DRAFT | PENDING_APPROVAL | REVISION_REQUESTED | APPROVED | REJECTED | SUPERSEDED
    currency: text("currency").notNull().default("PHP"),
    cameraCount: integer("camera_count").notNull().default(0),
    cableMeters: qty("cable_meters").notNull().default(0),
    equipmentCost: money("equipment_cost").notNull().default(0),
    equipmentPrice: money("equipment_price").notNull().default(0),
    installationCost: money("installation_cost").notNull().default(0),
    installationPrice: money("installation_price").notNull().default(0),
    grossBeforeDiscount: money("gross_before_discount").notNull().default(0),
    discountType: text("discount_type").notNull().default("NONE"), // NONE | PCT | AMOUNT
    discountValue: money("discount_value").notNull().default(0),
    discountAmount: money("discount_amount").notNull().default(0),
    discountReason: text("discount_reason").notNull().default(""),
    subtotal: money("subtotal").notNull().default(0),
    vatRate: pctCol("vat_rate").notNull().default(0),
    vatAmount: money("vat_amount").notNull().default(0),
    total: money("total").notNull().default(0),
    grossProfit: money("gross_profit").notNull().default(0),
    marginPct: pctCol("margin_pct").notNull().default(0),
    blockers: text("blockers").notNull().default("[]"),
    warnings: text("warnings").notNull().default("[]"),
    pricingSnapshot: text("pricing_snapshot").notNull().default("{}"),
    pricedAt: ts("priced_at"),
    paymentTerms: text("payment_terms").notNull().default(""),
    warrantyTerms: text("warranty_terms").notNull().default(""),
    validityDays: integer("validity_days").notNull().default(30),
    validUntil: text("valid_until").notNull().default(""),
    notes: text("notes").notNull().default(""),
    approvalId: uuid("approval_id"),
    approvedById: uuid("approved_by_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    decisionNote: text("decision_note").notNull().default(""),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("quotations_project_idx").on(t.projectId), index("quotations_status_idx").on(t.status)],
);

export const quotationItems = pgTable(
  "quotation_items",
  {
    id: id(),
    quotationId: uuid("quotation_id").notNull().references(() => quotations.id, { onDelete: "cascade" }),
    bomItemId: uuid("bom_item_id"),
    lineType: text("line_type").notNull().default("EQUIPMENT"), // EQUIPMENT | NOTE
    bomCategory: text("bom_category").notNull().default(""),
    description: text("description").notNull(),
    specification: text("specification").notNull().default(""),
    bomQuantity: qty("bom_quantity"),
    bomUnit: text("bom_unit").notNull().default(""),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    sku: text("sku").notNull().default(""),
    itemName: text("item_name").notNull().default(""),
    matchMethod: text("match_method").notNull().default("NONE"), // MEMORY | SKU | AI | MANUAL | ADDED | NONE
    matchConfirmed: boolean("match_confirmed").notNull().default(false),
    matchNote: text("match_note").notNull().default(""),
    quantity: qty("quantity"),
    unit: text("unit").notNull().default(""),
    quantityOverride: boolean("quantity_override").notNull().default(false),
    overrideReason: text("override_reason").notNull().default(""),
    unitCost: money("unit_cost"),
    markupPct: pctCol("markup_pct"),
    unitPrice: money("unit_price"),
    lineCost: money("line_cost"),
    linePrice: money("line_price"),
    priceSource: text("price_source").notNull().default(""),
    status: text("status").notNull().default("UNMAPPED"), // PRICED | MISSING_PRICE | UNMAPPED | UNIT_MISMATCH | NEEDS_CONFIRMATION | EXCLUDED | NOTE
    excludedReason: text("excluded_reason").notNull().default(""),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("quotation_items_quotation_idx").on(t.quotationId)],
);

/** Remembered, human-confirmed BOM-line → item matches (key = category|normalized description). */
export const quotationItemMappings = pgTable("quotation_item_mappings", {
  key: text("key").primaryKey(),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  confirmedById: uuid("confirmed_by_id").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

// ───────────────────────────── CLIENT PROPOSALS (Phase 7) ─────────────────────────────
// A proposal is the client-facing document built on an owner-approved quotation. It is released only
// after the owner's PROPOSAL_RELEASE approval; the approved version is archived (PDF + snapshot).

export const proposalTemplates = pgTable("proposal_templates", {
  id: id(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  sections: text("sections").notNull().default("[]"), // JSON TemplateSection[]
  isDefault: boolean("is_default").notNull().default(false),
  active: boolean("active").notNull().default(true),
  createdBy: text("created_by").notNull().default("system"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const clientProposals = pgTable(
  "client_proposals",
  {
    id: id(),
    number: text("number").notNull().unique(), // PRP-2026-0001
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
    quotationId: uuid("quotation_id").notNull().references(() => quotations.id, { onDelete: "restrict" }),
    templateId: uuid("template_id").references(() => proposalTemplates.id, { onDelete: "set null" }),
    revision: integer("revision").notNull().default(1),
    status: text("status").notNull().default("DRAFT"), // DRAFT | PENDING_APPROVAL | REVISION_REQUESTED | APPROVED | SENT | ACCEPTED | DECLINED | REJECTED | SUPERSEDED
    title: text("title").notNull(),
    sections: text("sections").notNull().default("[]"), // JSON ProposalSection[]
    recipientContactId: uuid("recipient_contact_id").references(() => clientContacts.id, { onDelete: "set null" }),
    recipientName: text("recipient_name").notNull().default(""),
    recipientEmail: text("recipient_email").notNull().default(""),
    coverMessage: text("cover_message").notNull().default(""),
    aiStatus: text("ai_status").notNull().default("PENDING"), // COMPLETED | UNAVAILABLE | FAILED | PARTIAL
    aiNote: text("ai_note").notNull().default(""),
    approvalId: uuid("approval_id"),
    approvedById: uuid("approved_by_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: ts("approved_at"),
    decisionNote: text("decision_note").notNull().default(""),
    archiveSnapshot: text("archive_snapshot").notNull().default(""), // JSON frozen at approval
    pdfKey: text("pdf_key").notNull().default(""),
    pdfSha256: text("pdf_sha256").notNull().default(""),
    pdfSize: integer("pdf_size"),
    archiveNote: text("archive_note").notNull().default(""),
    shareToken: text("share_token").unique(),
    sentAt: ts("sent_at"),
    sentById: uuid("sent_by_id").references(() => users.id, { onDelete: "set null" }),
    sentTo: text("sent_to").notNull().default(""),
    viewedAt: ts("viewed_at"),
    clientResponse: text("client_response").notNull().default(""),
    respondedAt: ts("responded_at"),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("client_proposals_project_idx").on(t.projectId), index("client_proposals_status_idx").on(t.status)],
);

// ───────────────────────────── SALES & MARKETING ─────────────────────────────

export const optOuts = pgTable(
  "opt_outs",
  {
    id: id(),
    channel: text("channel").notNull(),
    address: text("address").notNull(),
    reason: text("reason").notNull().default(""),
    source: text("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("opt_outs_channel_address").on(t.channel, t.address)],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    leadId: uuid("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    direction: text("direction").notNull(),
    status: text("status").notNull(),
    toAddress: text("to_address").notNull().default(""),
    fromAddress: text("from_address").notNull().default(""),
    subject: text("subject").notNull().default(""),
    body: text("body").notNull(),
    purpose: text("purpose").notNull().default("GENERAL"),
    agentKey: text("agent_key"),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    followUpId: uuid("follow_up_id"),
    proposalId: uuid("proposal_id"),
    dedupeHash: text("dedupe_hash"),
    externalId: text("external_id"),
    error: text("error"),
    analyzed: boolean("analyzed").notNull().default(false),
    analysis: text("analysis").notNull().default(""),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("messages_lead_idx").on(t.leadId, t.createdAt),
    index("messages_dedupe_idx").on(t.dedupeHash),
    index("messages_analysis_idx").on(t.direction, t.analyzed),
    index("messages_status_idx").on(t.status),
    index("messages_external_idx").on(t.externalId),
  ],
);

export const followUps = pgTable(
  "follow_ups",
  {
    id: id(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    proposalId: uuid("proposal_id"),
    kind: text("kind").notNull(),
    channel: text("channel").notNull().default("EMAIL"),
    dueAt: ts("due_at").notNull(),
    attempt: integer("attempt").notNull().default(1),
    status: text("status").notNull().default("PENDING"),
    note: text("note").notNull().default(""),
    outcome: text("outcome").notNull().default(""),
    messageId: uuid("message_id"),
    createdBy: text("created_by").notNull().default("system"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("follow_ups_due_idx").on(t.status, t.dueAt)],
);

export const campaigns = pgTable("campaigns", {
  id: id(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  objective: text("objective").notNull().default(""),
  channel: text("channel").notNull(),
  audience: text("audience").notNull().default(""),
  status: text("status").notNull().default("DRAFT"),
  content: text("content").notNull().default(""),
  budget: money("budget"),
  spend: money("spend"),
  startAt: ts("start_at"),
  endAt: ts("end_at"),
  externalPostId: text("external_post_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const knowledgeEntries = pgTable("knowledge_entries", {
  id: id(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  approved: boolean("approved").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ───────────────────────────── QUOTATIONS (interim, split in Phases 6–7) ─────────────────────────────

export const proposals = pgTable(
  "proposals",
  {
    id: id(),
    number: text("number").notNull().unique(),
    leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    status: text("status").notNull().default("DRAFT"),
    designSummary: text("design_summary").notNull().default(""),
    technicalSpecs: text("technical_specs").notNull().default("[]"),
    assumptions: text("assumptions").notNull().default("[]"),
    risks: text("risks").notNull().default("[]"),
    cameraCount: integer("camera_count").notNull().default(0),
    cableMeters: qty("cable_meters").notNull().default(0),
    equipmentCost: money("equipment_cost").notNull().default(0),
    equipmentPrice: money("equipment_price").notNull().default(0),
    installationCost: money("installation_cost").notNull().default(0),
    installationPrice: money("installation_price").notNull().default(0),
    discount: money("discount").notNull().default(0),
    subtotal: money("subtotal").notNull().default(0),
    vatRate: pctCol("vat_rate").notNull().default(0),
    vatAmount: money("vat_amount").notNull().default(0),
    total: money("total").notNull().default(0),
    grossProfit: money("gross_profit").notNull().default(0),
    marginPct: pctCol("margin_pct").notNull().default(0),
    pricingSnapshot: text("pricing_snapshot").notNull().default("{}"),
    paymentTerms: text("payment_terms").notNull().default(""),
    warrantyTerms: text("warranty_terms").notNull().default(""),
    validUntil: ts("valid_until"),
    generatedBy: text("generated_by").notNull().default("sales.proposal"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("proposals_lead_idx").on(t.leadId), index("proposals_status_idx").on(t.status)],
);

/** Immutable line snapshot: prices are copied at generation time and never re-read. */
export const proposalItems = pgTable("proposal_items", {
  id: id(),
  proposalId: uuid("proposal_id").notNull().references(() => proposals.id, { onDelete: "cascade" }),
  productId: uuid("product_id").references(() => products.id),
  kind: text("kind").notNull().default("EQUIPMENT"),
  description: text("description").notNull(),
  purpose: text("purpose").notNull().default(""),
  quantity: qty("quantity").notNull(),
  unit: text("unit").notNull().default("pc"),
  unitCost: money("unit_cost").notNull(),
  unitPrice: money("unit_price").notNull(),
  lineCost: money("line_cost").notNull(),
  linePrice: money("line_price").notNull(),
});

export const projectHandoffs = pgTable("project_handoffs", {
  id: id(),
  leadId: uuid("lead_id").notNull().references(() => leads.id, { onDelete: "cascade" }),
  proposalId: uuid("proposal_id").notNull(),
  dealApprovalId: uuid("deal_approval_id").notNull(),
  status: text("status").notNull().default("AWAITING_AUTHORIZATION"),
  customerInfo: text("customer_info").notNull(),
  approvedScope: text("approved_scope").notNull(),
  approvedQuotation: text("approved_quotation").notNull(),
  equipmentRequirements: text("equipment_requirements").notNull(),
  installationRequirements: text("installation_requirements").notNull(),
  plannedStartDate: ts("planned_start_date"),
  durationDays: integer("duration_days").notNull().default(7),
  customerCommitments: text("customer_commitments").notNull().default(""),
  authorizedBy: text("authorized_by"),
  authorizedAt: ts("authorized_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ───────────────────────────── Relations ─────────────────────────────

export const usersRelations = relations(users, ({ many }) => ({
  userRoles: many(userRoles),
  sessions: many(sessions),
  techProjects: many(projects, { relationName: "projectTechnician" }),
  salesProjects: many(projects, { relationName: "projectSales" }),
  inspections: many(siteInspections, { relationName: "inspectionTechnician" }),
}));
export const rolesRelations = relations(roles, ({ many }) => ({ rolePermissions: many(rolePermissions), userRoles: many(userRoles) }));
export const rolePermissionsRelations = relations(rolePermissions, ({ one }) => ({
  role: one(roles, { fields: [rolePermissions.roleId], references: [roles.id] }),
  permission: one(permissions, { fields: [rolePermissions.permissionId], references: [permissions.id] }),
}));
export const userRolesRelations = relations(userRoles, ({ one }) => ({
  user: one(users, { fields: [userRoles.userId], references: [users.id] }),
  role: one(roles, { fields: [userRoles.roleId], references: [roles.id] }),
}));
export const sessionsRelations = relations(sessions, ({ one }) => ({ user: one(users, { fields: [sessions.userId], references: [users.id] }) }));

export const clientsRelations = relations(clients, ({ many }) => ({ contacts: many(clientContacts), leads: many(leads), projects: many(projects), activities: many(clientActivities) }));
export const clientContactsRelations = relations(clientContacts, ({ one }) => ({
  company: one(clients, { fields: [clientContacts.clientId], references: [clients.id] }),
}));
export const clientActivitiesRelations = relations(clientActivities, ({ one }) => ({
  client: one(clients, { fields: [clientActivities.clientId], references: [clients.id] }),
}));
export const leadsRelations = relations(leads, ({ one, many }) => ({
  company: one(clients, { fields: [leads.clientId], references: [clients.id] }),
  contact: one(clientContacts, { fields: [leads.contactId], references: [clientContacts.id] }),
  campaign: one(campaigns, { fields: [leads.campaignId], references: [campaigns.id] }),
  activities: many(leadActivities),
  messages: many(messages),
  followUps: many(followUps),
  proposals: many(proposals),
  handoffs: many(projectHandoffs),
}));
export const leadActivitiesRelations = relations(leadActivities, ({ one }) => ({ lead: one(leads, { fields: [leadActivities.leadId], references: [leads.id] }) }));
export const messagesRelations = relations(messages, ({ one }) => ({
  lead: one(leads, { fields: [messages.leadId], references: [leads.id] }),
  campaign: one(campaigns, { fields: [messages.campaignId], references: [campaigns.id] }),
}));
export const followUpsRelations = relations(followUps, ({ one }) => ({ lead: one(leads, { fields: [followUps.leadId], references: [leads.id] }) }));
export const campaignsRelations = relations(campaigns, ({ many }) => ({ leads: many(leads), messages: many(messages) }));
export const proposalsRelations = relations(proposals, ({ one, many }) => ({
  lead: one(leads, { fields: [proposals.leadId], references: [leads.id] }),
  project: one(projects, { fields: [proposals.projectId], references: [projects.id] }),
  items: many(proposalItems),
}));
export const proposalItemsRelations = relations(proposalItems, ({ one }) => ({
  proposal: one(proposals, { fields: [proposalItems.proposalId], references: [proposals.id] }),
  product: one(products, { fields: [proposalItems.productId], references: [products.id] }),
}));
export const projectHandoffsRelations = relations(projectHandoffs, ({ one }) => ({ lead: one(leads, { fields: [projectHandoffs.leadId], references: [leads.id] }) }));
export const siteInspectionsRelations = relations(siteInspections, ({ one, many }) => ({
  project: one(projects, { fields: [siteInspections.projectId], references: [projects.id] }),
  technician: one(users, { fields: [siteInspections.assignedTechnicianId], references: [users.id], relationName: "inspectionTechnician" }),
  areas: many(inspectionAreas),
  drawings: many(inspectionDrawings),
  cables: many(cableMeasurements),
  equipment: many(inspectionEquipment),
  attachments: many(inspectionAttachments),
  notes: many(inspectionNotes),
  cameras: many(cameraLocations),
}));
export const inspectionAreasRelations = relations(inspectionAreas, ({ one }) => ({ inspection: one(siteInspections, { fields: [inspectionAreas.inspectionId], references: [siteInspections.id] }) }));
export const inspectionDrawingsRelations = relations(inspectionDrawings, ({ one }) => ({ inspection: one(siteInspections, { fields: [inspectionDrawings.inspectionId], references: [siteInspections.id] }) }));
export const cableMeasurementsRelations = relations(cableMeasurements, ({ one }) => ({ inspection: one(siteInspections, { fields: [cableMeasurements.inspectionId], references: [siteInspections.id] }) }));
export const inspectionEquipmentRelations = relations(inspectionEquipment, ({ one }) => ({ inspection: one(siteInspections, { fields: [inspectionEquipment.inspectionId], references: [siteInspections.id] }) }));
export const inspectionAttachmentsRelations = relations(inspectionAttachments, ({ one }) => ({ inspection: one(siteInspections, { fields: [inspectionAttachments.inspectionId], references: [siteInspections.id] }) }));
export const inspectionNotesRelations = relations(inspectionNotes, ({ one }) => ({ inspection: one(siteInspections, { fields: [inspectionNotes.inspectionId], references: [siteInspections.id] }) }));
export const cameraLocationsRelations = relations(cameraLocations, ({ one }) => ({ inspection: one(siteInspections, { fields: [cameraLocations.inspectionId], references: [siteInspections.id] }) }));
export const technicalReportsRelations = relations(technicalReports, ({ one, many }) => ({
  project: one(projects, { fields: [technicalReports.projectId], references: [projects.id] }),
  inspection: one(siteInspections, { fields: [technicalReports.inspectionId], references: [siteInspections.id] }),
  validatedBy: one(users, { fields: [technicalReports.validatedById], references: [users.id] }),
  items: many(technicalBomItems),
  validations: many(technicalValidations),
}));
export const technicalBomItemsRelations = relations(technicalBomItems, ({ one }) => ({ report: one(technicalReports, { fields: [technicalBomItems.reportId], references: [technicalReports.id] }) }));
export const technicalValidationsRelations = relations(technicalValidations, ({ one }) => ({ report: one(technicalReports, { fields: [technicalValidations.reportId], references: [technicalReports.id] }) }));
export const suppliersRelations = relations(suppliers, ({ many }) => ({ prices: many(supplierPrices) }));
export const supplierPricesRelations = relations(supplierPrices, ({ one }) => ({
  product: one(products, { fields: [supplierPrices.productId], references: [products.id] }),
  supplier: one(suppliers, { fields: [supplierPrices.supplierId], references: [suppliers.id] }),
}));
export const quotationsRelations = relations(quotations, ({ one, many }) => ({
  project: one(projects, { fields: [quotations.projectId], references: [projects.id] }),
  report: one(technicalReports, { fields: [quotations.technicalReportId], references: [technicalReports.id] }),
  approvedBy: one(users, { fields: [quotations.approvedById], references: [users.id] }),
  items: many(quotationItems),
}));
export const quotationItemsRelations = relations(quotationItems, ({ one }) => ({
  quotation: one(quotations, { fields: [quotationItems.quotationId], references: [quotations.id] }),
  product: one(products, { fields: [quotationItems.productId], references: [products.id] }),
}));
export const clientProposalsRelations = relations(clientProposals, ({ one }) => ({
  project: one(projects, { fields: [clientProposals.projectId], references: [projects.id] }),
  quotation: one(quotations, { fields: [clientProposals.quotationId], references: [quotations.id] }),
  template: one(proposalTemplates, { fields: [clientProposals.templateId], references: [proposalTemplates.id] }),
  approvedBy: one(users, { fields: [clientProposals.approvedById], references: [users.id] }),
  recipient: one(clientContacts, { fields: [clientProposals.recipientContactId], references: [clientContacts.id] }),
}));
export const projectsRelations = relations(projects, ({ one, many }) => ({
  client: one(clients, { fields: [projects.clientId], references: [clients.id] }),
  lead: one(leads, { fields: [projects.leadId], references: [leads.id] }),
  handoff: one(projectHandoffs, { fields: [projects.handoffId], references: [projectHandoffs.id] }),
  technician: one(users, { fields: [projects.assignedTechnicianId], references: [users.id], relationName: "projectTechnician" }),
  sales: one(users, { fields: [projects.assignedSalesId], references: [users.id], relationName: "projectSales" }),
  siteContact: one(clientContacts, { fields: [projects.siteContactId], references: [clientContacts.id] }),
  activities: many(projectActivities),
  tasks: many(tasks),
  inspections: many(siteInspections),
}));
export const projectActivitiesRelations = relations(projectActivities, ({ one }) => ({
  project: one(projects, { fields: [projectActivities.projectId], references: [projects.id] }),
}));
export const tasksRelations = relations(tasks, ({ one }) => ({
  lead: one(leads, { fields: [tasks.leadId], references: [leads.id] }),
  project: one(projects, { fields: [tasks.projectId], references: [projects.id] }),
}));
export const approvalsRelations = relations(approvals, ({ one }) => ({
  lead: one(leads, { fields: [approvals.leadId], references: [leads.id] }),
  project: one(projects, { fields: [approvals.projectId], references: [projects.id] }),
  decidedBy: one(users, { fields: [approvals.decidedById], references: [users.id] }),
}));

export type Lead = typeof leads.$inferSelect;
export type AiAgent = typeof aiAgents.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Proposal = typeof proposals.$inferSelect;
export type Product = typeof products.$inferSelect;
export type Approval = typeof approvals.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type FollowUp = typeof followUps.$inferSelect;
export type Project = typeof projects.$inferSelect;

