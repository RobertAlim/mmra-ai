/**
 * CCTV Solutions Engineer: produces a technical design from requirements, selecting products
 * strictly from the approved catalog (by id). Prices are never part of the AI output.
 */
import { z } from "zod";
import { db } from "@/db";
import { AGENT_KEYS, buildSystemPrompt, can, getAgent } from "@/lib/agents/registry";
import { generateJson } from "@/lib/ai/provider";
import type { Requirements } from "@/lib/sales/requirements";
import { summarizeRequirements } from "@/lib/sales/requirements";

const Design = z.object({
  designSummary: z.string(),
  technicalSpecs: z.array(z.string()).min(1),
  items: z.array(z.object({ productId: z.string(), quantity: z.number().positive(), purpose: z.string().default("") })).min(1),
  cableMeters: z.number().nonnegative(),
  assumptions: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
});
export type DesignResult = z.infer<typeof Design>;

export async function designCctvSystem(input: { leadId: string; requirements: Requirements; revisionNotes?: string; proposalAgentKey?: string }) {
  const engineer = await getAgent(AGENT_KEYS.SOLUTIONS_ENGINEER);
  if (!engineer || !can(engineer, "proposals.generate")) throw new Error("Technical Agent is inactive or lacks permission");

  const catalog = await db.query.products.findMany({
    where: (t, { and, eq, isNotNull }) => and(eq(t.active, true), eq(t.costApproved, true), isNotNull(t.supplierCost)),
  });
  if (catalog.length === 0) throw new Error("No products with approved supplier prices in the catalog");

  const catalogText = catalog
    .map((p) => `${p.id} | ${p.category} | ${p.brand} ${p.name} | ${p.specs.replace(/\s+/g, " ").slice(0, 220)} | unit: ${p.unit}`)
    .join("\n");

  const { data } = await generateJson(
    {
      purpose: "technical_proposal",
      agentKey: engineer.key,
      agentTier: engineer.modelTier,
      system: await buildSystemPrompt(engineer),
      refs: { leadId: input.leadId },
      maxTokens: 3000,
      prompt: `Customer requirements: ${summarizeRequirements(input.requirements) || "(minimal)"}
Requirements JSON: ${JSON.stringify(input.requirements)}
${input.revisionNotes ? `Owner/customer revision notes to address: ${input.revisionNotes}` : ""}

APPROVED CATALOG (id | category | product | specs | unit) — use ONLY these ids:
${catalogText}

Design the system. Include cameras, recorder with enough channels, storage sized for the retention, PoE switch/power, cabling (as catalog items if a cable product exists; ALSO give total cableMeters for labor), mounts/accessories as needed.
Return JSON: {"designSummary": string, "technicalSpecs": string[], "items": [{"productId": string, "quantity": number, "purpose": string}], "cableMeters": number, "assumptions": string[], "risks": string[]}`,
    },
    Design,
  );

  const valid = new Set(catalog.map((c) => c.id));
  const invalid = data.items.filter((i) => !valid.has(i.productId));
  if (invalid.length) throw new Error(`Engineer referenced products not in the approved catalog: ${invalid.map((i) => i.productId).join(", ")}`);
  // Merge duplicate lines and round quantities for countable units.
  const merged = new Map<string, { productId: string; quantity: number; purpose: string }>();
  for (const i of data.items) {
    const p = catalog.find((c) => c.id === i.productId)!;
    const qty = ["m", "meter", "meters", "ft"].includes(p.unit.toLowerCase()) ? i.quantity : Math.ceil(i.quantity);
    const prev = merged.get(i.productId);
    merged.set(i.productId, prev ? { ...prev, quantity: prev.quantity + qty, purpose: [prev.purpose, i.purpose].filter(Boolean).join("; ") } : { ...i, quantity: qty });
  }
  return { ...data, items: [...merged.values()] };
}
