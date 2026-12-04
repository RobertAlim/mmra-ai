import { eq } from "drizzle-orm";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import type { ModelTier } from "./constants";
import { DEFAULT_INSPECTION_SETTINGS, type InspectionSettings } from "./inspections/calc";
import { DEFAULT_TECHNICAL_SETTINGS, type TechnicalSettings } from "./technical/calc";

export type ApprovalMode = "ALWAYS" | "FIRST_CONTACT" | "NEVER";

export interface ChannelPolicy {
  enabled: boolean;
  /** When outbound messages need a human approval before sending. */
  approvalMode: ApprovalMode;
  /** Allow the AI to reply automatically to routine inbound questions on this channel. */
  autoReplyInbound: boolean;
  /** Max outbound messages per day on this channel (0 = unlimited). */
  dailyLimit: number;
  /** Local quiet hours – no automated sending between these times. */
  quietStart: string;
  quietEnd: string;
}

export interface SettingsShape {
  company: {
    name: string;
    tagline: string;
    address: string;
    phone: string;
    email: string;
    website: string;
    tin: string;
    currency: string;
    timezone: string;
  };
  ai: {
    provider: "anthropic" | "openai";
    models: Record<"anthropic" | "openai", Record<ModelTier, string>>;
    /** Which tier each kind of work uses (cost optimization). */
    purposeTiers: Record<string, ModelTier>;
    maxOutputTokens: number;
    /** Monthly AI budget in the AI cost currency; 0 disables the guard. */
    monthlyBudget: number;
    costCurrency: string;
  };
  pricing: {
    vatRatePct: number | null;
    installCostPerCamera: number | null;
    cableCostPerMeter: number | null;
    mobilizationCost: number | null;
    minMarginPct: number | null;
    quoteValidityDays: number;
    defaultPaymentTerms: string;
    defaultWarrantyTerms: string;
  };
  comms: Record<"EMAIL" | "SMS" | "MESSENGER" | "WEBSITE_CHAT", ChannelPolicy>;
  followups: {
    intervalsDays: number[];
    maxAttempts: number;
    proposalReminderDays: number[];
    defaultChannel: "EMAIL" | "SMS" | "MESSENGER";
  };
  sales: {
    proposalSendRequiresApproval: boolean;
    notifyOnStrongInterest: boolean;
    strongInterestScore: number;
    staleLeadDays: number;
  };
  /** Site inspection calculation constants (Phase 3). */
  inspection: InspectionSettings;
  /** Technical design standard sizes and analysis options (Phase 4). */
  technical: TechnicalSettings;
}

export const DEFAULT_SETTINGS: SettingsShape = {
  company: {
    name: "MMRA IT Solutions",
    tagline: "CCTV & Security Systems",
    address: "",
    phone: "",
    email: "",
    website: "",
    tin: "",
    currency: "PHP",
    timezone: "Asia/Manila",
  },
  ai: {
    provider: "openai",
    // Model names are configurable in Settings → AI; check your provider's current model list.
    models: {
      openai: { ECONOMY: "gpt-5-mini", STANDARD: "gpt-5", ADVANCED: "gpt-5" },
      anthropic: { ECONOMY: "claude-haiku-5-5", STANDARD: "claude-sonnet-5-5", ADVANCED: "claude-opus-5-5" },
    },
    purposeTiers: {
      lead_classification: "ECONOMY",
      response_analysis: "ECONOMY",
      follow_up: "ECONOMY",
      summarization: "ECONOMY",
      routine_reply: "ECONOMY",
      research: "STANDARD",
      introduction: "STANDARD",
      campaign_content: "STANDARD",
      qualification: "ADVANCED",
      technical_proposal: "ADVANCED",
      technical_analysis: "ADVANCED",
      quotation_matching: "ECONOMY",
      proposal_writing: "STANDARD",
      negotiation: "ADVANCED",
      ceo_briefing: "STANDARD",
      project_planning: "STANDARD",
    },
    maxOutputTokens: 2000,
    monthlyBudget: 0,
    costCurrency: "USD",
  },
  // Pricing values are intentionally empty: the owner must enter approved figures.
  // Proposal generation refuses to run until they are set.
  pricing: {
    vatRatePct: null,
    installCostPerCamera: null,
    cableCostPerMeter: null,
    mobilizationCost: null,
    minMarginPct: null,
    quoteValidityDays: 30,
    defaultPaymentTerms: "",
    defaultWarrantyTerms: "",
  },
  comms: {
    EMAIL: { enabled: true, approvalMode: "FIRST_CONTACT", autoReplyInbound: false, dailyLimit: 100, quietStart: "20:00", quietEnd: "08:00" },
    SMS: { enabled: false, approvalMode: "ALWAYS", autoReplyInbound: false, dailyLimit: 50, quietStart: "20:00", quietEnd: "08:00" },
    MESSENGER: { enabled: false, approvalMode: "ALWAYS", autoReplyInbound: false, dailyLimit: 100, quietStart: "21:00", quietEnd: "07:00" },
    WEBSITE_CHAT: { enabled: true, approvalMode: "NEVER", autoReplyInbound: true, dailyLimit: 0, quietStart: "00:00", quietEnd: "00:00" },
  },
  followups: { intervalsDays: [3, 5, 7], maxAttempts: 3, proposalReminderDays: [3, 7], defaultChannel: "EMAIL" },
  sales: { proposalSendRequiresApproval: true, notifyOnStrongInterest: true, strongInterestScore: 70, staleLeadDays: 7 },
  inspection: DEFAULT_INSPECTION_SETTINGS,
  technical: DEFAULT_TECHNICAL_SETTINGS,
};

type Key = keyof SettingsShape;

function merge<T>(base: T, override: unknown): T {
  if (override === null || override === undefined) return base;
  if (typeof base !== "object" || base === null || Array.isArray(base)) return override as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
    out[k] = k in out ? merge(out[k], v) : v;
  }
  return out as T;
}

export async function getSetting<K extends Key>(key: K): Promise<SettingsShape[K]> {
  const row = await db.query.systemSettings.findFirst({ where: eq(systemSettings.key, key) });
  if (!row) return DEFAULT_SETTINGS[key];
  try {
    return merge(DEFAULT_SETTINGS[key], JSON.parse(row.value));
  } catch {
    return DEFAULT_SETTINGS[key];
  }
}

export async function setSetting<K extends Key>(key: K, value: SettingsShape[K]) {
  const json = JSON.stringify(value);
  await db
    .insert(systemSettings)
    .values({ key, value: json })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value: json, updatedAt: new Date() } });
}

/** Hours/minutes in the company timezone. */
export function localClock(timezone: string, d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const hour = Number(get("hour")) % 24;
  return { day: days.indexOf(get("weekday")), minutes: hour * 60 + Number(get("minute")) };
}

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** True when `minutes` falls inside [start, end) – handles ranges crossing midnight. Equal start/end = never. */
export function inWindow(minutes: number, start: string, end: string) {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s === e) return false;
  return s < e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}
