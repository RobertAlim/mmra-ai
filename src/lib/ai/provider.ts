/**
 * Centralized AI provider + cost management.
 * Every AI call in the system goes through `generateText` / `generateJson` so that:
 *  - the model tier is chosen per purpose (economy for routine work, advanced for proposals/negotiation)
 *  - token usage and cost are recorded against agent, lead, campaign, proposal and project
 *  - a monthly budget guard can stop spending
 */
import { and, eq, gte, sql } from "drizzle-orm";
import type { z } from "zod";
import { db } from "@/db";
import { agentUsageLogs, aiAgents, modelPrices } from "@/db/schema";
import type { ModelTier } from "@/lib/constants";
import { getSetting } from "@/lib/settings";

export class AiNotConfiguredError extends Error {}
export class AiBudgetExceededError extends Error {}

export interface AiCall {
  purpose: string;
  system: string;
  prompt: string;
  history?: { role: "user" | "assistant"; content: string }[];
  agentKey?: string;
  agentTier?: string;
  tier?: ModelTier;
  maxTokens?: number;
  /** Images for vision-capable models (short-lived URLs). Attached to the final user message. */
  images?: { url: string; detail?: "low" | "high" | "auto" }[];
  refs?: { leadId?: string | null; campaignId?: string | null; proposalId?: string | null; projectId?: string | null; taskId?: string | null };
}

export interface AiResult {
  text: string;
  model: string;
  tier: ModelTier;
  inputTokens: number;
  outputTokens: number;
  cost: number;
}

export async function resolveModel(purpose: string, agentTier?: string, override?: ModelTier, agentModel?: string | null) {
  const ai = await getSetting("ai");
  const tier = (override ?? ai.purposeTiers[purpose] ?? (agentTier as ModelTier) ?? "STANDARD") as ModelTier;
  const provider = (process.env.AI_PROVIDER as "anthropic" | "openai") || ai.provider;
  // Model selection per agent: an explicit agent model wins over the tier mapping.
  const model = agentModel?.trim() || ai.models[provider]?.[tier];
  if (!model) throw new AiNotConfiguredError(`No model configured for provider ${provider} tier ${tier}`);
  return { provider, model, tier, maxTokens: ai.maxOutputTokens, budget: ai.monthlyBudget };
}

export async function monthToDateAiSpend() {
  const start = new Date();
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${agentUsageLogs.cost}), 0)`.mapWith(Number) })
    .from(agentUsageLogs)
    .where(gte(agentUsageLogs.createdAt, start));
  return Number(row?.total ?? 0);
}

export function aiConfigured() {
  const provider = process.env.AI_PROVIDER || "openai";
  return provider === "openai" ? !!process.env.OPENAI_API_KEY : !!process.env.ANTHROPIC_API_KEY;
}

// ── Reliability: bounded concurrency + retries with exponential backoff ──
const MAX_CONCURRENT = Number(process.env.AI_MAX_CONCURRENCY || 4);
let active = 0;
const waiting: (() => void)[] = [];
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

export class AiHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const retryable = (e: unknown) => (e instanceof AiHttpError ? e.status === 429 || e.status >= 500 : !(e instanceof AiNotConfiguredError) && e instanceof TypeError);

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await withSlot(fn);
    } catch (e) {
      last = e;
      if (!retryable(e) || i === attempts - 1) break;
      await new Promise((r) => setTimeout(r, 800 * 2 ** i + Math.random() * 300));
    }
  }
  throw last;
}

async function callAnthropic(model: string, call: AiCall, maxTokens: number) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new AiNotConfiguredError("ANTHROPIC_API_KEY is not set");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system: call.system,
      messages: [
        ...(call.history ?? []),
        {
          role: "user",
          content: call.images?.length ? [...call.images.map((i) => ({ type: "image", source: { type: "url", url: i.url } })), { type: "text", text: call.prompt }] : call.prompt,
        },
      ],
    }),
  });
  const data = (await res.json()) as {
    content?: { type: string; text?: string }[];
    usage?: { input_tokens: number; output_tokens: number };
    error?: { message: string };
  };
  if (!res.ok) throw new AiHttpError(res.status, `Anthropic API ${res.status}: ${data.error?.message ?? "request failed"}`);
  const text = (data.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
  return { text, inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 };
}

async function callOpenAI(model: string, call: AiCall, maxTokens: number) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new AiNotConfiguredError("OPENAI_API_KEY is not set");
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_completion_tokens: maxTokens,
      messages: [
        { role: "system", content: call.system },
        ...(call.history ?? []),
        {
          role: "user",
          content: call.images?.length ? [{ type: "text", text: call.prompt }, ...call.images.map((i) => ({ type: "image_url", image_url: { url: i.url, detail: i.detail ?? "auto" } }))] : call.prompt,
        },
      ],
    }),
  });
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens: number; completion_tokens: number };
    error?: { message: string };
  };
  if (!res.ok) throw new AiHttpError(res.status, `OpenAI API ${res.status}: ${data.error?.message ?? "request failed"}`);
  return {
    text: data.choices?.[0]?.message?.content ?? "",
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}

export async function generateText(call: AiCall): Promise<AiResult> {
  const agentRow = call.agentKey ? await db.query.aiAgents.findFirst({ where: eq(aiAgents.key, call.agentKey) }) : null;
  const { provider, model, tier, maxTokens, budget } = await resolveModel(call.purpose, call.agentTier ?? agentRow?.modelTier, call.tier, agentRow?.model);
  if (budget > 0) {
    const spent = await monthToDateAiSpend();
    if (spent >= budget) throw new AiBudgetExceededError(`Monthly AI budget reached (${spent.toFixed(2)} of ${budget})`);
  }
  const limit = call.maxTokens ?? maxTokens;
  const out = await withRetry(() => (provider === "openai" ? callOpenAI(model, call, limit) : callAnthropic(model, call, limit)));

  const price = await db.query.modelPrices.findFirst({ where: eq(modelPrices.model, model) });
  const cost = price ? (out.inputTokens * price.inputPerMTok + out.outputTokens * price.outputPerMTok) / 1_000_000 : 0;

  await db.insert(agentUsageLogs).values({
    provider,
    model,
    tier,
    purpose: call.purpose,
    agentKey: call.agentKey ?? null,
    inputTokens: out.inputTokens,
    outputTokens: out.outputTokens,
    cost,
    priced: !!price,
    leadId: call.refs?.leadId ?? null,
    campaignId: call.refs?.campaignId ?? null,
    proposalId: call.refs?.proposalId ?? null,
    projectId: call.refs?.projectId ?? null,
    taskId: call.refs?.taskId ?? null,
  });

  return { text: out.text, model, tier, inputTokens: out.inputTokens, outputTokens: out.outputTokens, cost };
}

function extractJson(text: string) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start < 0) throw new Error("No JSON found in model output");
  const open = candidate[start];
  const close = open === "{" ? "}" : "]";
  const end = candidate.lastIndexOf(close);
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Calls the model and validates a JSON answer against a zod schema (one corrective retry). */
export async function generateJson<T extends z.ZodTypeAny>(call: AiCall, schema: T): Promise<{ data: z.infer<T>; result: AiResult }> {
  const system = `${call.system}\n\nRespond ONLY with valid JSON matching the requested structure. No prose before or after the JSON.`;
  let result = await generateText({ ...call, system });
  let parsed = schema.safeParse(safeExtract(result.text));
  if (!parsed.success) {
    result = await generateText({
      ...call,
      images: undefined,
      system,
      history: [
        ...(call.history ?? []),
        { role: "user", content: call.prompt },
        { role: "assistant", content: result.text },
      ],
      prompt: `Your previous answer was not valid for the required JSON structure: ${parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ")}. Return the corrected JSON only.`,
    });
    parsed = schema.safeParse(safeExtract(result.text));
    if (!parsed.success) throw new Error(`AI returned invalid JSON for ${call.purpose}`);
  }
  return { data: parsed.data, result };
}

function safeExtract(text: string) {
  try {
    return extractJson(text);
  } catch {
    return undefined;
  }
}

/** AI spend grouped by a reference column. */
export async function aiSpendBy(column: "leadId" | "campaignId" | "proposalId" | "agentKey" | "purpose" | "model") {
  const col = agentUsageLogs[column];
  return db
    .select({
      key: col,
      cost: sql<number>`coalesce(sum(${agentUsageLogs.cost}), 0)`.mapWith(Number),
      calls: sql<number>`count(*)`.mapWith(Number),
      tokens: sql<number>`coalesce(sum(${agentUsageLogs.inputTokens} + ${agentUsageLogs.outputTokens}), 0)`.mapWith(Number),
    })
    .from(agentUsageLogs)
    .where(and(sql`${col} is not null`))
    .groupBy(col)
    .orderBy(sql`3 desc`);
}
