// Shared enum-like values for the whole application.

export const DEPARTMENTS = ["CORE", "EXECUTIVE", "CCTV", "CCTV_PROJECT", "SALES"] as const;
export const MODEL_TIERS = ["ECONOMY", "STANDARD", "ADVANCED"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

// ── Sales pipeline ──
export const STAGES = [
  { key: "NEW_LEAD", label: "New Lead" },
  { key: "RESEARCHING", label: "Researching" },
  { key: "CONTACTED", label: "Contacted" },
  { key: "INTERESTED", label: "Interested" },
  { key: "QUALIFIED", label: "Qualified" },
  { key: "TECHNICAL_ASSESSMENT", label: "Technical Assessment" },
  { key: "PROPOSAL_PREPARATION", label: "Proposal Preparation" },
  { key: "PROPOSAL_SENT", label: "Proposal Sent" },
  { key: "NEGOTIATION", label: "Negotiation" },
  { key: "AWAITING_OWNER_APPROVAL", label: "Awaiting Owner Approval" },
  { key: "DEAL_APPROVED", label: "Deal Approved" },
  { key: "PROJECT_AWAITING_AUTHORIZATION", label: "Project Awaiting Authorization" },
  { key: "PROJECT_ACTIVATED", label: "Project Activated" },
  { key: "WON", label: "Won" },
  { key: "LOST", label: "Lost" },
  { key: "DISQUALIFIED", label: "Disqualified" },
] as const;
export type StageKey = (typeof STAGES)[number]["key"];
export const STAGE_LABEL: Record<string, string> = Object.fromEntries(STAGES.map((s) => [s.key, s.label]));

/** Stages a user (or agent) may move a lead into directly. The rest are set only by approval actions. */
export const MANUAL_STAGES: StageKey[] = [
  "NEW_LEAD",
  "RESEARCHING",
  "CONTACTED",
  "INTERESTED",
  "QUALIFIED",
  "TECHNICAL_ASSESSMENT",
  "PROPOSAL_PREPARATION",
  "NEGOTIATION",
  "LOST",
  "DISQUALIFIED",
];
/** Stages controlled exclusively by the approval workflow. */
export const CONTROLLED_STAGES: StageKey[] = [
  "PROPOSAL_SENT",
  "AWAITING_OWNER_APPROVAL",
  "DEAL_APPROVED",
  "PROJECT_AWAITING_AUTHORIZATION",
  "PROJECT_ACTIVATED",
  "WON",
];
export const CLOSED_STAGES: StageKey[] = ["WON", "LOST", "DISQUALIFIED"];
/** Leads in these stages must not receive automated sales outreach / follow-ups. */
export const NO_AUTOMATION_STAGES: StageKey[] = [
  "AWAITING_OWNER_APPROVAL",
  "DEAL_APPROVED",
  "PROJECT_AWAITING_AUTHORIZATION",
  "PROJECT_ACTIVATED",
  "WON",
  "LOST",
  "DISQUALIFIED",
];

export const LEAD_SOURCES = [
  { key: "WEBSITE", label: "Website inquiry" },
  { key: "WEBSITE_CHAT", label: "Website chat" },
  { key: "FACEBOOK", label: "Facebook Page inquiry" },
  { key: "REFERRAL", label: "Referral" },
  { key: "DIRECTORY", label: "Public business directory" },
  { key: "AUTHORIZED_RESEARCH", label: "Authorized business research source" },
  { key: "MANUAL", label: "Manually registered prospect" },
  { key: "SMS", label: "SMS inquiry" },
  { key: "EMAIL", label: "Email inquiry" },
] as const;
export const SOURCE_LABEL: Record<string, string> = Object.fromEntries(LEAD_SOURCES.map((s) => [s.key, s.label]));

/**
 * Basis on which MMRA may contact a lead. Drives the communication policy.
 *  INBOUND               – the prospect contacted MMRA first
 *  OPTED_IN              – explicit consent recorded (form checkbox, written request)
 *  REFERRAL_INTRODUCED   – introduced by a referrer with the prospect's knowledge
 *  BUSINESS_CONTACT      – a published business contact (e.g. company info email) – email only, with opt-out
 *  NONE                  – no basis; no outbound contact allowed
 */
export const CONTACT_PERMISSIONS = [
  { key: "INBOUND", label: "Inbound (they contacted us)" },
  { key: "OPTED_IN", label: "Opted in (consent recorded)" },
  { key: "REFERRAL_INTRODUCED", label: "Referral introduction" },
  { key: "BUSINESS_CONTACT", label: "Published business contact (email only)" },
  { key: "NONE", label: "None – do not contact" },
] as const;

export const CHANNELS = ["EMAIL", "SMS", "MESSENGER", "WEBSITE_CHAT"] as const;
export type Channel = (typeof CHANNELS)[number];

export const APPROVAL_TYPES = {
  OUTBOUND_MESSAGE: "Outbound message",
  PROPOSAL_SEND: "Quotation release (legacy sales quote)",
  QUOTATION_APPROVAL: "Quotation approval",
  PROPOSAL_RELEASE: "Proposal release",
  DISCOUNT: "Discount request",
  CAMPAIGN_LAUNCH: "Campaign launch",
  SALES_DEAL: "Sales deal approval",
  PROJECT_ACTIVATION: "Project activation",
} as const;
export type ApprovalType = keyof typeof APPROVAL_TYPES;
/** Approval types only the OWNER can decide. */
export const OWNER_ONLY_APPROVALS: ApprovalType[] = ["SALES_DEAL", "PROJECT_ACTIVATION", "PROPOSAL_SEND", "QUOTATION_APPROVAL", "PROPOSAL_RELEASE", "DISCOUNT"];

export const PRODUCT_CATEGORIES = [
  "CAMERA",
  "RECORDER",
  "STORAGE",
  "NETWORK",
  "POWER",
  "CABLE",
  "ACCESSORY",
  "MOUNT",
  "DISPLAY",
  "OTHER",
] as const;

/** Permissions an agent can be granted by administrators. */
export const AGENT_PERMISSIONS = [
  { key: "leads.create", label: "Create / register leads" },
  { key: "leads.update", label: "Update lead records & stages" },
  { key: "leads.research", label: "Research lead business information" },
  { key: "leads.qualify", label: "Qualify leads & score" },
  { key: "comms.draft", label: "Draft customer messages" },
  { key: "comms.send", label: "Send messages (subject to channel policy)" },
  { key: "followups.manage", label: "Schedule & run follow-ups" },
  { key: "proposals.generate", label: "Generate technical proposals" },
  { key: "proposals.request_send", label: "Request approval to send proposals" },
  { key: "campaigns.create", label: "Create campaign content" },
  { key: "deals.submit", label: "Submit deals for owner approval" },
  { key: "tasks.create", label: "Create tasks" },
  { key: "reports.create", label: "Write reports / briefings" },
  { key: "projects.plan", label: "Plan activated CCTV projects" },
] as const;

export const AGENT_TOOLS = [
  { key: "crm", label: "CRM read/write" },
  { key: "web_research", label: "Fetch a lead's own website (robots.txt respected)" },
  { key: "knowledge_base", label: "Approved company information" },
  { key: "email", label: "Email channel" },
  { key: "sms", label: "SMS channel" },
  { key: "messenger", label: "Facebook Messenger channel" },
  { key: "website_chat", label: "Website chat channel" },
  { key: "product_catalog", label: "CCTV product catalog (approved prices)" },
  { key: "pricing_engine", label: "Company pricing rules" },
  { key: "facebook_page", label: "Facebook Page posting" },
  { key: "analytics", label: "Sales analytics" },
] as const;
