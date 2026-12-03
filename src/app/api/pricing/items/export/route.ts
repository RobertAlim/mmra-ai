/** CSV export of the item master with the price each item currently uses (pricing.view). */
import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { listItems } from "@/lib/pricing/service";

export const dynamic = "force-dynamic";

const esc = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "pricing.view")) return new NextResponse("Forbidden", { status: 403 });
  const items = await listItems({ category: req.nextUrl.searchParams.get("category") ?? undefined, filter: "all" });
  const head = ["sku", "name", "category", "brand", "unit", "standard_cost", "price_in_use", "price_source", "active", "notes", "specs"];
  const lines = items.map((i) => [i.sku, i.name, i.category, i.brand, i.unit, i.standardCost, i.costApproved ? i.supplierCost : "", i.costApproved ? i.priceSource : "", i.active ? "yes" : "no", i.notes, i.specs].map(esc).join(","));
  return new NextResponse([head.join(","), ...lines].join("\r\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="mmra-items-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" },
  });
}
