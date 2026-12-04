/**
 * Quotation Agent (Phase 6): validated technical BOM → items → prices → markup → quotation → owner approval.
 *
 *  - Prices come only from the item master's price in use (Phase 5) and the markup rules. A line without a
 *    price is flagged MISSING_PRICE and blocks submission – nothing is estimated.
 *  - Line → item matches: remembered human matches (confirmed), exact SKU mention and AI suggestions (both need confirming).
 *  - Discounts by anyone other than the owner become DISCOUNT approvals.
 *  - Submission creates an owner-only QUOTATION_APPROVAL; an approved quotation is immutable.
 */
import { and, count, desc, eq, inArray, isNull, like, max, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { agentMessages, approvals, products, projects, quotationItemMappings, quotationItems, quotations, technicalBomItems, technicalReports } from "@/db/schema";
import { AGENT_KEYS, buildSystemPrompt, getAgent } from "@/lib/agents/registry";
import { enqueueTask, registerTaskHandler, TASK_TYPES } from "@/lib/agents/tasks";
import { aiConfigured, generateJson } from "@/lib/ai/provider";
import { cancelPendingApprovals, createApproval } from "@/lib/approvals";
import type { SessionUser } from "@/lib/auth";
import { notify } from "@/lib/log";
import { changeProjectStatus, logProjectActivity } from "@/lib/projects";
import { audit } from "@/lib/security";
import { getSetting } from "@/lib/settings";
import { errorMessage, parseJson } from "@/lib/util";
import { BOM_TO_ITEM_CATEGORIES, convertQuantity, mappingKey, priceLine, quotationTotals } from "./calc";

export type QuoteUser = Pick<SessionUser, "id" | "name" | "permissions">;
const has = (u: QuoteUser, p: string) => u.permissions.includes(p as never);
type Line = typeof quotationItems.$inferSelect;
type Quote = typeof quotations.$inferSelect;

export class QuotationError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const QUOTE_STATUS: Record<string, { label: string; tone: string }> = {
  DRAFT: { label: "Draft", tone: "mute" },
  PENDING_APPROVAL: { label: "Awaiting owner approval", tone: "warn" },
  REVISION_REQUESTED: { label: "Revision requested", tone: "warn" },
  APPROVED: { label: "Approved", tone: "ok" },
  REJECTED: { label: "Rejected", tone: "bad" },
  SUPERSEDED: { label: "Superseded", tone: "mute" },
};
const EDITABLE = ["DRAFT", "REVISION_REQUESTED"];
const OPEN = ["DRAFT", "PENDING_APPROVAL", "REVISION_REQUESTED"];

async function nextNumber() {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(quotations).where(like(quotations.number, `QT-${year}-%`));
  return `QT-${year}-${String(Number(n) + 1).padStart(4, "0")}`;
}

async function quoteSettings() {
  const [pricing, rules] = await Promise.all([getSetting("pricing"), db.query.pricingRules.findMany()]);
  return {
    pricing,
    markups: new Map(rules.map((r) => [r.category, r.markupPct])),
    settings: {
      vatRatePct: pricing.vatRatePct,
      installCostPerCamera: pricing.installCostPerCamera,
      cableCostPerMeter: pricing.cableCostPerMeter,
      mobilizationCost: pricing.mobilizationCost,
      minMarginPct: pricing.minMarginPct,
      installationMarkupPct: rules.find((r) => r.category === "INSTALLATION")?.markupPct ?? null,
    },
  };
}

/** Prices one line from the item's current price in use. Returns the fields to store. */
function priceFromItem(line: Pick<Line, "lineType" | "status" | "productId" | "bomQuantity" | "bomUnit" | "quantity" | "quantityOverride" | "matchConfirmed" | "matchMethod">, item: typeof products.$inferSelect | undefined, markups: Map<string, number>) {
  const blank = { unitCost: null, markupPct: null, unitPrice: null, lineCost: null, linePrice: null, priceSource: "" };
  if (line.lineType === "NOTE") return { ...blank, status: "NOTE", matchNote: "" };
  if (line.status === "EXCLUDED") return { ...blank, status: "EXCLUDED" };
  if (!line.productId || !item) return { ...blank, status: "UNMAPPED", quantity: line.quantityOverride ? line.quantity : null };
  const base = { sku: item.sku, itemName: `${item.brand ? `${item.brand} ` : ""}${item.name}`, unit: item.unit };
  if (item.deletedAt || !item.active) return { ...blank, ...base, status: "MISSING_PRICE", matchNote: "Item is inactive or archived" };
  let quantity = line.quantity;
  let note = "";
  if (!line.quantityOverride) {
    const conv = convertQuantity(line.bomQuantity ?? 0, line.bomUnit, item);
    if (!conv.ok) return { ...blank, ...base, status: "UNIT_MISMATCH", quantity: null, matchNote: conv.note };
    quantity = conv.quantity;
    note = conv.note;
  }
  if (quantity === null || quantity <= 0) return { ...blank, ...base, status: "UNIT_MISMATCH", quantity, matchNote: "Enter a quantity" };
  if (!item.costApproved || item.supplierCost === null || !item.priceSource) return { ...blank, ...base, quantity, status: "MISSING_PRICE", matchNote: `${item.sku} has no price in use – set one in Pricing` };
  const markup = markups.get(item.category);
  if (markup === undefined) return { ...blank, ...base, quantity, status: "MISSING_PRICE", matchNote: `No markup rule for ${item.category}` };
  const p = priceLine(item.supplierCost, markup, quantity);
  return {
    ...base,
    quantity,
    unitCost: item.supplierCost,
    markupPct: markup,
    ...p,
    priceSource: item.priceSource,
    status: line.matchConfirmed ? "PRICED" : "NEEDS_CONFIRMATION",
    matchNote: note,
  };
}

/** Re-prices every line from current prices and recomputes totals, blockers and the pricing snapshot. Drafts only. */
export async function recompute(quotationId: string) {
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, quotationId) });
  if (!q) throw new QuotationError("Quotation not found", 404);
  if (!EDITABLE.includes(q.status)) throw new QuotationError("Only draft quotations can be re-priced.");
  const lines = await db.query.quotationItems.findMany({ where: eq(quotationItems.quotationId, quotationId), orderBy: (t, { asc }) => asc(t.sortOrder) });
  const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
  const items = ids.length ? await db.query.products.findMany({ where: inArray(products.id, ids) }) : [];
  const { settings, markups } = await quoteSettings();
  const priced: Line[] = [];
  for (const l of lines) {
    const upd = priceFromItem(l, items.find((i) => i.id === l.productId), markups);
    const next = { ...l, ...upd } as Line;
    await db.update(quotationItems).set(upd).where(eq(quotationItems.id, l.id));
    priced.push(next);
  }
  const report = await db.query.technicalReports.findFirst({ where: eq(technicalReports.id, q.technicalReportId) });
  const calc = parseJson<{ cabling?: { totalM?: number } }>(report?.calculations ?? "{}", {});
  const cameraCount = Math.round(priced.filter((l) => l.bomCategory === "CAMERA" && l.status !== "EXCLUDED" && l.lineType !== "NOTE").reduce((s, l) => s + (l.bomQuantity ?? 0), 0));
  const cableMeters = calc.cabling?.totalM ?? 0;
  const t = quotationTotals({ lines: priced, cameraCount, cableMeters, discount: { type: q.discountType as "NONE", value: q.discountValue }, settings });
  const lineBlockers = [
    ...priced.filter((l) => l.status === "UNMAPPED").map((l) => `“${l.description}”: choose the item to quote.`),
    ...priced.filter((l) => l.status === "MISSING_PRICE").map((l) => `“${l.description}”: ${l.matchNote || "no price"}.`),
    ...priced.filter((l) => l.status === "UNIT_MISMATCH").map((l) => `“${l.description}”: ${l.matchNote}.`),
    ...priced.filter((l) => l.status === "NEEDS_CONFIRMATION").map((l) => `“${l.description}”: confirm the AI-suggested item ${l.sku}.`),
  ];
  if (!priced.some((l) => l.status === "PRICED" || l.status === "NEEDS_CONFIRMATION")) lineBlockers.push("No priced lines.");
  const [row] = await db
    .update(quotations)
    .set({
      cameraCount,
      cableMeters,
      equipmentCost: t.equipmentCost,
      equipmentPrice: t.equipmentPrice,
      installationCost: t.installationCost,
      installationPrice: t.installationPrice,
      grossBeforeDiscount: t.grossBeforeDiscount,
      discountAmount: t.discountAmount,
      subtotal: t.subtotal,
      vatRate: t.vatRate,
      vatAmount: t.vatAmount,
      total: t.total,
      grossProfit: t.grossProfit,
      marginPct: t.marginPct,
      blockers: JSON.stringify([...lineBlockers, ...t.blockers]),
      warnings: JSON.stringify(t.warnings),
      pricingSnapshot: JSON.stringify({ pricedAt: new Date().toISOString(), markups: Object.fromEntries(markups), settings, installationFormula: t.installationFormula }),
      pricedAt: new Date(),
      version: sql`${quotations.version} + 1`,
    })
    .where(eq(quotations.id, quotationId))
    .returning();
  return row;
}

// ───────────────────────── Matching ─────────────────────────

const AiMatchSchema = z.object({ matches: z.array(z.object({ ref: z.number().int(), productId: z.string().nullable(), reason: z.string().default("") })).default([]) });

async function aiMatch(unmatched: { ref: number; category: string; description: string; specification: string; quantity: number | null; unit: string }[], projectId: string) {
  const agent = await getAgent(AGENT_KEYS.QUOTATION);
  if (!unmatched.length || !aiConfigured() || !agent?.active) return { matches: new Map<number, { productId: string; reason: string }>(), note: !unmatched.length ? "" : !aiConfigured() ? "AI not configured – unmatched lines need manual mapping." : "Quotation Agent inactive." };
  const catalog = await db.query.products.findMany({ where: and(eq(products.active, true), isNull(products.deletedAt)) });
  const candidates = new Map<number, typeof catalog>();
  for (const u of unmatched) candidates.set(u.ref, catalog.filter((c) => (BOM_TO_ITEM_CATEGORIES[u.category] ?? BOM_TO_ITEM_CATEGORIES.OTHER).includes(c.category)).slice(0, 80));
  const withCandidates = unmatched.filter((u) => candidates.get(u.ref)!.length);
  if (!withCandidates.length) return { matches: new Map(), note: "No catalog items exist in the matching categories." };
  try {
    const { data } = await generateJson(
      {
        purpose: "quotation_matching",
        agentKey: agent.key,
        agentTier: agent.modelTier,
        refs: { projectId },
        maxTokens: 2000,
        system: await buildSystemPrompt(agent, "TASK: Match technical BOM lines to catalog items. Choose only from the candidates listed for each line, by id. If no candidate clearly fits the specification, return null. Never invent items, prices or quantities."),
        prompt: `BOM LINES AND CANDIDATES:\n${withCandidates
          .map(
            (u) =>
              `LINE ${u.ref}: [${u.category}] ${u.description} | spec: ${u.specification || "—"} | qty ${u.quantity ?? "?"} ${u.unit}\n${candidates
                .get(u.ref)!
                .map((c) => `  - ${c.id} | ${c.sku} | ${c.brand} ${c.name} | ${c.specs.replace(/\s+/g, " ").slice(0, 160)} | per ${c.unit}`)
                .join("\n")}`,
          )
          .join("\n\n")}\n\nReturn JSON: {"matches": [{"ref": number, "productId": string | null, "reason": string}]}`,
      },
      AiMatchSchema,
    );
    const out = new Map<number, { productId: string; reason: string }>();
    for (const m of data.matches) {
      if (!m.productId) continue;
      if (!candidates.get(m.ref)?.some((c) => c.id === m.productId)) continue; // not among the allowed candidates
      out.set(m.ref, { productId: m.productId, reason: m.reason.slice(0, 300) });
    }
    return { matches: out, note: "" };
  } catch (e) {
    return { matches: new Map(), note: `AI matching failed: ${errorMessage(e)}` };
  }
}

// ───────────────────────── Generate ─────────────────────────

export async function generateQuotation(reportId: string, actor: { user?: QuoteUser; agent?: boolean }) {
  if (actor.user && !has(actor.user, "quotations.manage")) throw new QuotationError("You cannot prepare quotations.", 403);
  const report = await db.query.technicalReports.findFirst({ where: eq(technicalReports.id, reportId) });
  if (!report) throw new QuotationError("Technical report not found", 404);
  if (report.status !== "VALIDATED") throw new QuotationError("Only a validated technical report can be quoted.");
  const open = await db.query.quotations.findFirst({ where: and(eq(quotations.technicalReportId, reportId), inArray(quotations.status, OPEN)) });
  if (open) return open;
  const project = (await db.query.projects.findFirst({ where: eq(projects.id, report.projectId) }))!;
  if (["IN_PROGRESS", "COMPLETED", "CANCELLED"].includes(project.status)) throw new QuotationError(`Project is ${project.status.toLowerCase().replace("_", " ")}.`);
  const bom = await db.query.technicalBomItems.findMany({ where: eq(technicalBomItems.reportId, reportId), orderBy: (t, { asc }) => asc(t.sortOrder) });
  const [{ rev }] = await db.select({ rev: max(quotations.revision) }).from(quotations).where(eq(quotations.projectId, project.id));
  const [pricing, company] = await Promise.all([getSetting("pricing"), getSetting("company")]);
  const label = actor.user?.name ?? "Quotation Agent";

  // Older drafts for the project are replaced by this one.
  const olderDrafts = await db.query.quotations.findMany({ where: and(eq(quotations.projectId, project.id), inArray(quotations.status, OPEN)) });
  for (const o of olderDrafts) {
    await db.update(quotations).set({ status: "SUPERSEDED" }).where(eq(quotations.id, o.id));
    await cancelPendingApprovals("quotation", o.id, "Superseded by a new quotation");
  }

  let q: Quote | undefined;
  for (let attempt = 0; attempt < 3 && !q; attempt++) {
    try {
      [q] = await db
        .insert(quotations)
        .values({ number: await nextNumber(), projectId: project.id, technicalReportId: reportId, revision: (rev ?? 0) + 1, currency: company.currency, paymentTerms: pricing.defaultPaymentTerms, warrantyTerms: pricing.defaultWarrantyTerms, validityDays: pricing.quoteValidityDays, createdBy: label })
        .returning();
    } catch (e) {
      if (attempt === 2 || !String(e).includes("unique")) throw e;
    }
  }
  const quote = q!;

  // ── Match lines ──
  const memory = new Map((await db.select().from(quotationItemMappings)).map((m) => [m.key, m.productId]));
  const catalog = await db.query.products.findMany({ where: and(eq(products.active, true), isNull(products.deletedAt)) });
  const bySkuWord = (text: string) => catalog.filter((c) => c.sku.length >= 3 && new RegExp(`(^|[^A-Za-z0-9-])${c.sku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9-]|$)`, "i").test(text));
  const rows: (typeof quotationItems.$inferInsert)[] = bom.map((b, i) => {
    const base = { quotationId: quote.id, bomItemId: b.id, bomCategory: b.category, description: b.description, specification: b.specification, bomQuantity: b.quantity, bomUnit: b.unit, sortOrder: i };
    if (b.category === "LABOR_NOTE") return { ...base, lineType: "NOTE", status: "NOTE" };
    const remembered = memory.get(mappingKey(b.category, b.description));
    if (remembered && catalog.some((c) => c.id === remembered)) return { ...base, productId: remembered, matchMethod: "MEMORY", matchConfirmed: true };
    const sku = bySkuWord(`${b.description} ${b.specification}`);
    // A SKU mentioned in the line is a strong hint, but a person still confirms it.
    if (sku.length === 1) return { ...base, productId: sku[0].id, matchMethod: "SKU", matchConfirmed: false, matchNote: `SKU ${sku[0].sku} appears in the BOM line` };
    return { ...base, matchMethod: "NONE" };
  });
  const unmatched = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.lineType !== "NOTE" && !r.productId);
  const ai = await aiMatch(unmatched.map(({ r, i }) => ({ ref: i, category: r.bomCategory!, description: r.description, specification: r.specification ?? "", quantity: r.bomQuantity ?? null, unit: r.bomUnit ?? "" })), project.id);
  for (const { r, i } of unmatched) {
    const m = ai.matches.get(i);
    if (m) Object.assign(r, { productId: m.productId, matchMethod: "AI", matchConfirmed: false, matchNote: m.reason });
  }
  if (rows.length) await db.insert(quotationItems).values(rows);
  const priced = await recompute(quote.id);

  if (project.status === "TECHNICAL_DESIGN") await changeProjectStatus(project.id, "QUOTATION", { type: "AGENT", id: AGENT_KEYS.QUOTATION, label: "Quotation Agent", system: true }, `quotation ${quote.number}`);
  const blockers = parseJson<string[]>(priced.blockers, []);
  await logProjectActivity(project.id, "AGENT", `Quotation Agent prepared draft ${quote.number} from ${report.code}: ${rows.length} lines${blockers.length ? `, ${blockers.length} item(s) need attention` : ", all priced"}.${ai.note ? ` ${ai.note}` : ""}`, { type: "AGENT", id: AGENT_KEYS.QUOTATION, label: "Quotation Agent" });
  await db.insert(agentMessages).values({ fromAgentKey: AGENT_KEYS.QUOTATION, toAgentKey: AGENT_KEYS.CEO, projectId: project.id, kind: "RESULT", content: JSON.stringify({ quotationId: quote.id, number: quote.number, blockers: blockers.length, needsHuman: blockers.length ? "Map / price flagged lines" : "Submit for owner approval" }) });
  for (const roleKey of ["OWNER", "ADMIN"]) await notify("IMPORTANT", `Draft quotation ${quote.number}`, `${project.code} – ${project.name}: ${blockers.length ? `${blockers.length} line(s) need attention before approval` : "all lines priced – ready to submit for approval"}.`, `/quotations/${quote.id}`, { roleKey });
  await audit({ actorType: actor.user ? "USER" : "AGENT", actorId: actor.user?.id ?? AGENT_KEYS.QUOTATION, actorLabel: label, action: "quotation.generate", entityType: "quotation", entityId: quote.id, projectId: project.id });
  return priced;
}

registerTaskHandler(TASK_TYPES.QUOTATION_PREP, async (task) => {
  const { reportId } = parseJson<{ reportId?: string }>(task.payload, {});
  if (!reportId) throw new Error("Task payload has no reportId");
  const q = await generateQuotation(reportId, { agent: true });
  return `${q.number} prepared`;
});

export async function queueQuotationPrep(reportId: string, projectId: string) {
  return enqueueTask({ agentKey: AGENT_KEYS.QUOTATION, type: TASK_TYPES.QUOTATION_PREP, payload: { reportId }, projectId, createdBy: "system", dedupeKey: `report:${reportId}`, priority: 4 });
}

// ───────────────────────── Editing ─────────────────────────

async function editable(user: QuoteUser, id: string, baseVersion?: number) {
  if (!has(user, "quotations.manage")) throw new QuotationError("You cannot change quotations.", 403);
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, id) });
  if (!q) throw new QuotationError("Quotation not found", 404);
  if (!EDITABLE.includes(q.status)) throw new QuotationError(`Quotation is ${QUOTE_STATUS[q.status]?.label.toLowerCase() ?? q.status} and cannot be changed.`);
  if (baseVersion !== undefined && q.version !== baseVersion) throw new QuotationError("The quotation changed since you opened it – reload and try again.", 409);
  return q;
}

async function remember(line: Line, productId: string, userId: string) {
  if (!line.bomItemId) return;
  const key = mappingKey(line.bomCategory, line.description);
  await db.insert(quotationItemMappings).values({ key, productId, confirmedById: userId }).onConflictDoUpdate({ target: quotationItemMappings.key, set: { productId, confirmedById: userId } });
}

export interface LinePatch {
  productId?: string | null;
  confirm?: boolean;
  quantity?: number | null;
  overrideReason?: string;
  exclude?: string;
  include?: boolean;
}

export async function updateLine(user: QuoteUser, quotationId: string, lineId: string, patch: LinePatch, baseVersion?: number) {
  const q = await editable(user, quotationId, baseVersion);
  const line = await db.query.quotationItems.findFirst({ where: and(eq(quotationItems.id, lineId), eq(quotationItems.quotationId, q.id)) });
  if (!line) throw new QuotationError("Line not found", 404);
  const set: Partial<typeof quotationItems.$inferInsert> = {};
  if (patch.productId !== undefined) {
    if (patch.productId) {
      const item = await db.query.products.findFirst({ where: eq(products.id, patch.productId) });
      if (!item || item.deletedAt) throw new QuotationError("Item not found");
      Object.assign(set, { productId: item.id, matchMethod: line.matchMethod === "ADDED" ? "ADDED" : "MANUAL", matchConfirmed: true, matchNote: "" });
      await remember(line, item.id, user.id);
    } else Object.assign(set, { productId: null, matchMethod: "NONE", matchConfirmed: false, sku: "", itemName: "" });
  }
  if (patch.confirm) {
    if (!line.productId) throw new QuotationError("Nothing to confirm on this line.");
    set.matchConfirmed = true;
    await remember(line, line.productId, user.id);
  }
  if (patch.quantity !== undefined) {
    if (patch.quantity === null) Object.assign(set, { quantityOverride: false, overrideReason: "" });
    else {
      if (!(patch.quantity > 0)) throw new QuotationError("Quantity must be greater than zero.");
      if (!patch.overrideReason?.trim()) throw new QuotationError("Give a reason for changing the BOM quantity.");
      Object.assign(set, { quantity: patch.quantity, quantityOverride: true, overrideReason: patch.overrideReason.trim() });
    }
  }
  if (patch.exclude !== undefined) {
    if (!patch.exclude.trim()) throw new QuotationError("Give a reason for excluding the line.");
    Object.assign(set, { status: "EXCLUDED", excludedReason: patch.exclude.trim() });
  }
  if (patch.include) Object.assign(set, { status: "UNMAPPED", excludedReason: "" });
  await db.update(quotationItems).set(set).where(eq(quotationItems.id, line.id));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.line", entityType: "quotation", entityId: q.id, projectId: q.projectId, detail: { line: line.description, patch } });
  return recompute(q.id);
}

export async function confirmAllMatches(user: QuoteUser, quotationId: string, baseVersion?: number) {
  const q = await editable(user, quotationId, baseVersion);
  const lines = await db.query.quotationItems.findMany({ where: and(eq(quotationItems.quotationId, q.id), eq(quotationItems.matchConfirmed, false), ne(quotationItems.status, "EXCLUDED")) });
  for (const l of lines.filter((x) => x.productId)) {
    await db.update(quotationItems).set({ matchConfirmed: true }).where(eq(quotationItems.id, l.id));
    await remember(l, l.productId!, user.id);
  }
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.confirm_matches", entityType: "quotation", entityId: q.id, projectId: q.projectId, detail: { lines: lines.length } });
  return recompute(q.id);
}

export async function addLine(user: QuoteUser, quotationId: string, input: { productId: string; quantity: number; note: string }, baseVersion?: number) {
  const q = await editable(user, quotationId, baseVersion);
  const item = await db.query.products.findFirst({ where: eq(products.id, input.productId) });
  if (!item || item.deletedAt) throw new QuotationError("Item not found");
  if (!(input.quantity > 0)) throw new QuotationError("Quantity must be greater than zero.");
  if (!input.note.trim()) throw new QuotationError("Explain why this item is added (it is not in the validated BOM).");
  const [{ m }] = await db.select({ m: max(quotationItems.sortOrder) }).from(quotationItems).where(eq(quotationItems.quotationId, q.id));
  await db.insert(quotationItems).values({
    quotationId: q.id,
    lineType: "EQUIPMENT",
    bomCategory: "ADDED",
    description: item.name,
    specification: item.specs.slice(0, 300),
    bomQuantity: input.quantity,
    bomUnit: item.unit,
    productId: item.id,
    matchMethod: "ADDED",
    matchConfirmed: true,
    quantity: input.quantity,
    quantityOverride: true,
    overrideReason: input.note.trim(),
    sortOrder: (m ?? 0) + 1,
  });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.add_line", entityType: "quotation", entityId: q.id, projectId: q.projectId, detail: { sku: item.sku, quantity: input.quantity, note: input.note } });
  return recompute(q.id);
}

export async function removeAddedLine(user: QuoteUser, quotationId: string, lineId: string) {
  const q = await editable(user, quotationId);
  const line = await db.query.quotationItems.findFirst({ where: and(eq(quotationItems.id, lineId), eq(quotationItems.quotationId, q.id)) });
  if (!line || line.matchMethod !== "ADDED") throw new QuotationError("Only added lines can be removed; exclude BOM lines instead.");
  await db.delete(quotationItems).where(eq(quotationItems.id, line.id));
  return recompute(q.id);
}

export async function updateTerms(user: QuoteUser, quotationId: string, input: { paymentTerms: string; warrantyTerms: string; validityDays: number; notes: string }) {
  const q = await editable(user, quotationId);
  if (!Number.isInteger(input.validityDays) || input.validityDays < 1 || input.validityDays > 365) throw new QuotationError("Validity must be 1–365 days.");
  await db.update(quotations).set({ paymentTerms: input.paymentTerms.slice(0, 2000), warrantyTerms: input.warrantyTerms.slice(0, 2000), validityDays: input.validityDays, notes: input.notes.slice(0, 5000) }).where(eq(quotations.id, q.id));
  return q;
}

export async function reprice(user: QuoteUser, quotationId: string) {
  const q = await editable(user, quotationId);
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.reprice", entityType: "quotation", entityId: q.id, projectId: q.projectId });
  return recompute(q.id);
}

// ───────────────────────── Discounts ─────────────────────────

const DiscountSchema = z.object({ type: z.enum(["NONE", "PCT", "AMOUNT"]), value: z.number().finite().min(0), reason: z.string().trim().max(1000) });

/** Owner applies directly; anyone else with quotations.manage creates an owner-only DISCOUNT approval. */
export async function setDiscount(user: QuoteUser, quotationId: string, raw: { type: string; value: number; reason: string }) {
  const parsed = DiscountSchema.safeParse(raw);
  if (!parsed.success) throw new QuotationError("Invalid discount");
  const d = parsed.data;
  if (d.type === "PCT" && d.value > 100) throw new QuotationError("Percentage discount cannot exceed 100%.");
  if (d.type !== "NONE" && d.value <= 0) throw new QuotationError("Enter a discount value.");
  if (d.type !== "NONE" && !d.reason) throw new QuotationError("Give a reason for the discount.");
  const q = await editable(user, quotationId);
  if (has(user, "approvals.decide_financial")) {
    await db.update(quotations).set({ discountType: d.type, discountValue: d.type === "NONE" ? 0 : d.value, discountReason: d.type === "NONE" ? "" : d.reason }).where(eq(quotations.id, q.id));
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.discount", entityType: "quotation", entityId: q.id, projectId: q.projectId, detail: d });
    await recompute(q.id);
    return { applied: true as const };
  }
  const project = await db.query.projects.findFirst({ where: eq(projects.id, q.projectId) });
  const appr = await createApproval({
    type: "DISCOUNT",
    title: `Discount on ${q.number}: ${d.type === "PCT" ? `${d.value}%` : `${q.currency} ${d.value.toLocaleString("en-PH")}`}`,
    summary: `${project?.code ?? ""} – ${d.reason}`,
    payload: { quotationId: q.id, number: q.number, type: d.type, value: d.value, reason: d.reason, currentSubtotal: q.subtotal, currentMarginPct: q.marginPct },
    entityType: "quotation",
    entityId: q.id,
    projectId: q.projectId,
    amount: d.type === "AMOUNT" ? d.value : Math.round(q.grossBeforeDiscount * d.value) / 100,
    requestedBy: user.name,
  });
  return { applied: false as const, approvalId: appr.id };
}

// ───────────────────────── Approval ─────────────────────────

export async function submitForApproval(user: QuoteUser, quotationId: string, baseVersion?: number) {
  await editable(user, quotationId, baseVersion);
  const q = await recompute(quotationId);
  const blockers = parseJson<string[]>(q.blockers, []);
  if (blockers.length) throw new QuotationError(`Cannot submit: ${blockers.slice(0, 5).join(" ")}${blockers.length > 5 ? ` (+${blockers.length - 5} more)` : ""}`);
  const [project, lines] = await Promise.all([
    db.query.projects.findFirst({ where: eq(projects.id, q.projectId), with: { client: true } }),
    db.query.quotationItems.findMany({ where: eq(quotationItems.quotationId, q.id), orderBy: (t, { asc }) => asc(t.sortOrder) }),
  ]);
  const pendingDiscount = await db.query.approvals.findFirst({ where: and(eq(approvals.type, "DISCOUNT"), eq(approvals.entityId, q.id), eq(approvals.status, "PENDING")) });
  if (pendingDiscount) throw new QuotationError("A discount request is still waiting for the owner.");
  const appr = await createApproval({
    type: "QUOTATION_APPROVAL",
    title: `${q.number} – ${project?.name ?? ""}: ${q.currency} ${q.total.toLocaleString("en-PH", { minimumFractionDigits: 2 })}`,
    summary: `GP ${q.grossProfit.toLocaleString("en-PH")} (${q.marginPct}%) · ${lines.filter((l) => l.status === "PRICED").length} priced lines`,
    payload: {
      quotationId: q.id,
      number: q.number,
      project: `${project?.code} – ${project?.name}`,
      client: project?.client?.name ?? "",
      equipmentPrice: q.equipmentPrice,
      installationPrice: q.installationPrice,
      discountAmount: q.discountAmount,
      discountReason: q.discountReason,
      subtotal: q.subtotal,
      vatAmount: q.vatAmount,
      total: q.total,
      grossProfit: q.grossProfit,
      marginPct: q.marginPct,
      warnings: parseJson<string[]>(q.warnings, []),
      lines: lines.filter((l) => l.status === "PRICED").map((l) => ({ sku: l.sku, description: l.itemName || l.description, qty: l.quantity, unit: l.unit, unitPrice: l.unitPrice, linePrice: l.linePrice })),
    },
    entityType: "quotation",
    entityId: q.id,
    projectId: q.projectId,
    amount: q.total,
    requestedBy: user.name,
  });
  await db.update(quotations).set({ status: "PENDING_APPROVAL", approvalId: appr.id, version: q.version + 1 }).where(eq(quotations.id, q.id));
  await logProjectActivity(q.projectId, "APPROVAL", `Quotation ${q.number} submitted for owner approval by ${user.name} (total ${q.currency} ${q.total.toLocaleString("en-PH")}).`, { type: "USER", id: user.id, label: user.name });
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.submit", entityType: "quotation", entityId: q.id, projectId: q.projectId });
  return appr;
}

export async function withdrawSubmission(user: QuoteUser, quotationId: string) {
  if (!has(user, "quotations.manage")) throw new QuotationError("You cannot change quotations.", 403);
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, quotationId) });
  if (!q || q.status !== "PENDING_APPROVAL") throw new QuotationError("Only a quotation awaiting approval can be withdrawn.");
  await cancelPendingApprovals("quotation", q.id, `Withdrawn by ${user.name}`);
  await db.update(quotations).set({ status: "DRAFT", approvalId: null }).where(eq(quotations.id, q.id));
  await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "quotation.withdraw", entityType: "quotation", entityId: q.id, projectId: q.projectId });
}

/** Called from decideApproval (owner only). */
export async function onQuotationDecision(approvalId: string, decision: "APPROVED" | "REJECTED" | "REVISION_REQUESTED", note: string, userId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr) throw new Error("Approval not found");
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, appr.entityId) });
  if (!q || q.status !== "PENDING_APPROVAL") throw new Error("Quotation is no longer awaiting approval");
  if (decision === "APPROVED") {
    const { timezone } = await getSetting("company");
    const until = new Date(Date.now() + q.validityDays * 86400000).toLocaleDateString("en-CA", { timeZone: timezone });
    // Earlier approved quotations for the project are superseded by this one.
    await db.update(quotations).set({ status: "SUPERSEDED" }).where(and(eq(quotations.projectId, q.projectId), eq(quotations.status, "APPROVED")));
    await db.update(quotations).set({ status: "APPROVED", approvedById: userId, approvedAt: new Date(), validUntil: until, decisionNote: note }).where(eq(quotations.id, q.id));
    await logProjectActivity(q.projectId, "APPROVAL", `Owner approved quotation ${q.number} (valid until ${until}). Ready for the proposal.`, { type: "USER", id: userId, label: "Owner" });
    await db.insert(agentMessages).values({ fromAgentKey: AGENT_KEYS.QUOTATION, toAgentKey: AGENT_KEYS.PROPOSAL, projectId: q.projectId, kind: "HANDOFF", content: JSON.stringify({ quotationId: q.id, number: q.number, total: q.total }) });
    // Step 10: the Proposal Agent drafts the client proposal.
    await enqueueTask({ agentKey: AGENT_KEYS.PROPOSAL, type: TASK_TYPES.PROPOSAL_PREP, payload: { quotationId: q.id }, projectId: q.projectId, createdBy: "system", dedupeKey: `quotation:${q.id}`, priority: 4 });
  } else {
    await db.update(quotations).set({ status: decision === "REJECTED" ? "REJECTED" : "REVISION_REQUESTED", decisionNote: note, approvalId: null }).where(eq(quotations.id, q.id));
    await logProjectActivity(q.projectId, "APPROVAL", `Owner ${decision === "REJECTED" ? "rejected" : "requested a revision of"} quotation ${q.number}: ${note}`, { type: "USER", id: userId, label: "Owner" });
  }
  await notify("IMPORTANT", `Quotation ${q.number} ${decision.toLowerCase().replace("_", " ")}`, note || "Decision recorded.", `/quotations/${q.id}`, { roleKey: "ADMIN" });
}

/** Called from decideApproval for DISCOUNT approvals (owner only). */
export async function onDiscountDecision(approvalId: string, decision: "APPROVED" | "REJECTED" | "REVISION_REQUESTED", note: string, userId: string) {
  const appr = await db.query.approvals.findFirst({ where: eq(approvals.id, approvalId) });
  if (!appr || appr.entityType !== "quotation") return;
  const p = JSON.parse(appr.payload) as { quotationId: string; type: "PCT" | "AMOUNT"; value: number; reason: string };
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, p.quotationId) });
  if (!q) throw new Error("Quotation not found");
  if (decision === "APPROVED") {
    if (!EDITABLE.includes(q.status)) throw new Error("The quotation is no longer a draft – withdraw it before applying the discount.");
    await db.update(quotations).set({ discountType: p.type, discountValue: p.value, discountReason: `${p.reason} (approved by owner)` }).where(eq(quotations.id, q.id));
    await recompute(q.id);
  }
  await logProjectActivity(q.projectId, "APPROVAL", `Discount request on ${q.number} ${decision.toLowerCase().replace("_", " ")}${note ? `: ${note}` : ""}.`, { type: "USER", id: userId, label: "Owner" });
}

/** Starts a new revision from the latest validated technical report of the project. */
export async function newRevision(user: QuoteUser, quotationId: string) {
  if (!has(user, "quotations.manage")) throw new QuotationError("You cannot prepare quotations.", 403);
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, quotationId) });
  if (!q) throw new QuotationError("Quotation not found", 404);
  if (["PENDING_APPROVAL"].includes(q.status)) throw new QuotationError("Withdraw the submission first.");
  const latest = await db.query.technicalReports.findFirst({ where: and(eq(technicalReports.projectId, q.projectId), eq(technicalReports.status, "VALIDATED")), orderBy: desc(technicalReports.validatedAt) });
  if (!latest) throw new QuotationError("No validated technical report for this project.");
  if (EDITABLE.includes(q.status)) await db.update(quotations).set({ status: "SUPERSEDED" }).where(eq(quotations.id, q.id));
  const next = await generateQuotation(latest.id, { user });
  // Carry over commercial terms and discount from the previous revision.
  await db.update(quotations).set({ paymentTerms: q.paymentTerms, warrantyTerms: q.warrantyTerms, validityDays: q.validityDays, notes: q.notes, discountType: q.discountType, discountValue: q.discountValue, discountReason: q.discountReason }).where(eq(quotations.id, next.id));
  return recompute(next.id);
}

// ───────────────────────── Reading ─────────────────────────

export async function listQuotations(f: { status?: string } = {}) {
  return db.query.quotations.findMany({
    where: f.status ? eq(quotations.status, f.status) : ne(quotations.status, "SUPERSEDED"),
    orderBy: desc(quotations.createdAt),
    limit: 300,
    with: { project: { with: { client: true } }, report: true },
  });
}

export async function getQuotation(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const q = await db.query.quotations.findFirst({ where: eq(quotations.id, id), with: { project: { with: { client: true } }, report: true, approvedBy: true } });
  if (!q) return null;
  const [lines, discountRequests, priceChanged] = await Promise.all([
    db.query.quotationItems.findMany({ where: eq(quotationItems.quotationId, id), orderBy: (t, { asc }) => asc(t.sortOrder), with: { product: true } }),
    db.query.approvals.findMany({ where: and(eq(approvals.type, "DISCOUNT"), eq(approvals.entityId, id)), orderBy: desc(approvals.createdAt) }),
    // Items whose price in use changed after this draft was priced.
    q.pricedAt && EDITABLE.includes(q.status)
      ? db
          .select({ n: count() })
          .from(products)
          .innerJoin(quotationItems, eq(quotationItems.productId, products.id))
          .where(and(eq(quotationItems.quotationId, id), sql`${products.updatedAt} > ${q.pricedAt}`))
      : Promise.resolve([{ n: 0 }]),
  ]);
  return { q, lines, discountRequests, pricesChangedSince: Number(priceChanged[0]?.n ?? 0), blockers: parseJson<string[]>(q.blockers, []), warnings: parseJson<string[]>(q.warnings, []), snapshot: parseJson<Record<string, unknown>>(q.pricingSnapshot, {}), editable: EDITABLE.includes(q.status) };
}

export async function quotationsForProject(projectId: string) {
  return db.query.quotations.findMany({ where: eq(quotations.projectId, projectId), orderBy: desc(quotations.createdAt) });
}

export async function catalogForPicker() {
  return db.query.products.findMany({ where: and(eq(products.active, true), isNull(products.deletedAt)), orderBy: (t, { asc }) => [asc(t.category), asc(t.name)] });
}
