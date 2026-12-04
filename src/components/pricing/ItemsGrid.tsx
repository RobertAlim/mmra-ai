"use client";
/**
 * Spreadsheet-style item editor. Edit cells inline, add rows, or paste a block copied from Excel /
 * Google Sheets (tab-separated) starting at any cell. Only changed rows are sent when saving.
 * Paste column order: SKU · Name · Category · Brand · Unit · Pack · Standard cost · Notes · Specifications
 */
import { Plus, Undo2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { saveItemsAction } from "@/app/actions/pricing";
import { SubmitButton } from "@/components/SubmitButton";

export interface GridItem {
  id: string | null;
  sku: string;
  name: string;
  category: string;
  brand: string;
  unit: string;
  /** e.g. "305 m" – content of one selling unit, used to convert BOM quantities */
  pack: string;
  standardCost: number | null;
  notes: string;
  specs: string;
  active: boolean;
  // read-only
  priceInUse: number | null;
  priceSource: string;
  outdated: boolean;
  supplierCount: number;
}

const COLS = ["sku", "name", "category", "brand", "unit", "pack", "standardCost", "notes", "specs"] as const;
type Col = (typeof COLS)[number];
const EDITABLE: Col[] = [...COLS];

const blank = (): GridItem => ({ id: null, sku: "", name: "", category: "OTHER", brand: "", unit: "pc", pack: "", standardCost: null, notes: "", specs: "", active: true, priceInUse: null, priceSource: "", outdated: false, supplierCount: 0 });
const key = (r: GridItem) => JSON.stringify([r.sku, r.name, r.category, r.brand, r.unit, r.pack.trim(), r.standardCost, r.notes, r.specs, r.active]);

/** "305 m" → { packQty: 305, packUnit: "m" }; "" → none; anything else → "bad". */
export function parsePack(v: string): { packQty: number | null; packUnit: string } | "bad" {
  const t = v.trim();
  if (!t) return { packQty: null, packUnit: "" };
  const m = t.match(/^([\d.,]+)\s*([A-Za-z]+)$/);
  if (!m) return "bad";
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? { packQty: n, packUnit: m[2] } : "bad";
}

function parseCost(v: string): number | null | "bad" {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t.replace(/[₱,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : "bad";
}

export function ItemsGrid({ initial, categories, editable, currency }: { initial: GridItem[]; categories: readonly string[]; editable: boolean; currency: string }) {
  const [rows, setRows] = useState<GridItem[]>(initial);
  const [costText, setCostText] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState("");
  const original = useMemo(() => new Map(initial.map((r) => [r.id, key(r)])), [initial]);
  const changed = rows.filter((r) => (r.id ? original.get(r.id) !== key(r) : r.sku.trim() || r.name.trim()));
  const badCost = [...Object.entries(costText).filter(([, t]) => parseCost(t) === "bad").map(([i]) => Number(i)), ...rows.map((r, i) => (parsePack(r.pack) === "bad" ? i : -1)).filter((i) => i >= 0)];

  const set = (i: number, patch: Partial<GridItem>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const cell = (i: number, c: Col) => `cell-${i}-${c}`;
  const focus = (i: number, c: Col) => (document.getElementById(cell(i, c)) as HTMLInputElement | null)?.focus();

  const onKey = (e: KeyboardEvent<HTMLElement>, i: number, c: Col) => {
    if (e.key === "Enter" || (e.key === "ArrowDown" && e.altKey === false && (e.target as HTMLElement).tagName === "INPUT")) {
      e.preventDefault();
      if (i === rows.length - 1 && e.key === "Enter") setRows((rs) => [...rs, blank()]);
      setTimeout(() => focus(i + 1, c), 0);
    } else if (e.key === "ArrowUp" && (e.target as HTMLElement).tagName === "INPUT") {
      e.preventDefault();
      focus(Math.max(0, i - 1), c);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLElement>, i: number, c: Col) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return; // normal single-cell paste
    e.preventDefault();
    const lines = text.replace(/\r/g, "").split("\n").filter((l, k, a) => l !== "" || k < a.length - 1);
    const start = COLS.indexOf(c);
    const next = [...rows];
    const texts = { ...costText };
    let unknownCats = 0;
    lines.forEach((line, li) => {
      const cells = line.split("\t");
      const idx = i + li;
      if (!next[idx]) next[idx] = blank();
      const r = { ...next[idx] };
      cells.forEach((val, ci) => {
        const col = COLS[start + ci];
        if (!col) return;
        const v = val.trim();
        if (col === "standardCost") {
          texts[idx] = v;
          const n = parseCost(v);
          if (n !== "bad") r.standardCost = n;
        } else if (col === "category") {
          const cat = v.toUpperCase();
          if (categories.includes(cat)) r.category = cat;
          else if (v) unknownCats++;
        } else r[col] = v;
      });
      next[idx] = r;
    });
    setRows(next);
    setCostText(texts);
    setMsg(`Pasted ${lines.length} row(s)${unknownCats ? ` – ${unknownCats} unknown category value(s) left unchanged` : ""}. Review and click Save.`);
  };

  const payload = JSON.stringify(
    changed.map((r) => {
      const pack = parsePack(r.pack);
      return { id: r.id, sku: r.sku, name: r.name, category: r.category, brand: r.brand, specs: r.specs, unit: r.unit || "pc", standardCost: r.standardCost, notes: r.notes, active: r.active, ...(pack === "bad" ? { packQty: null, packUnit: "" } : pack) };
    }),
  );
  const ro = !editable;

  return (
    <form action={saveItemsAction} onSubmit={(e) => badCost.length && e.preventDefault()}>
      <input type="hidden" name="rows" value={payload} />
      {editable && (
        <div className="no-print mb-2 flex flex-wrap items-center gap-2">
          <button type="button" className="small secondary" onClick={() => setRows((r) => [...r, blank()])}><Plus className="size-4" /> Add row</button>
          <button type="button" className="small secondary" onClick={() => { setRows(initial); setCostText({}); setMsg(""); }} disabled={!changed.length}><Undo2 className="size-4" /> Discard changes</button>
          <SubmitButton disabled={!changed.length || badCost.length > 0} confirm={changed.some((r) => r.id && original.get(r.id) !== key(r) && initial.find((x) => x.id === r.id)?.standardCost !== r.standardCost) ? "Some standard costs changed. Items priced at their standard cost will use the new cost in new quotations. Continue?" : undefined}>
            Save {changed.length ? `${changed.length} row(s)` : ""}
          </SubmitButton>
          <span className="small muted">Tip: copy cells from Excel and paste into any cell (SKU · Name · Category · Brand · Unit · Pack · Standard cost · Notes · Specifications).</span>
        </div>
      )}
      {msg && <p className="small" style={{ margin: "0 0 8px" }}>{msg}</p>}
      {badCost.length > 0 && <p className="small text-red-700">Fix the highlighted cells (cost: numbers only; pack: quantity and unit, e.g. 305 m).</p>}
      <div className="overflow-auto rounded-xl border border-neutral-200" style={{ maxHeight: "68vh" }}>
        <table className="grid-sheet" style={{ minWidth: 1340, borderSpacing: 0 }}>
          <thead className="sticky top-0 z-10">
            <tr>
              <th style={{ width: 36 }}>#</th><th style={{ width: 130 }}>SKU</th><th style={{ minWidth: 220 }}>Name</th><th style={{ width: 130 }}>Category</th><th style={{ width: 110 }}>Brand</th><th style={{ width: 60 }}>Unit</th><th style={{ width: 90 }} title="Content of one unit, e.g. 305 m per box">Pack</th>
              <th className="num" style={{ width: 120 }}>Standard cost</th><th className="num" style={{ width: 150 }}>Price in use</th><th style={{ minWidth: 160 }}>Notes</th><th style={{ minWidth: 200 }}>Specifications</th><th style={{ width: 60 }}>Active</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const dirty = r.id ? original.get(r.id) !== key(r) : !!(r.sku || r.name);
              const inp = (c: Col, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
                <input
                  id={cell(i, c)}
                  value={String(r[c] ?? "")}
                  readOnly={ro}
                  onChange={(e) => set(i, { [c]: e.target.value } as Partial<GridItem>)}
                  onKeyDown={(e) => onKey(e, i, c)}
                  onPaste={(e) => editable && onPaste(e, i, c)}
                  className="sheet-input"
                  {...extra}
                />
              );
              return (
                <tr key={r.id ?? `new-${i}`} style={{ background: dirty ? "#fefce8" : r.active ? undefined : "#f5f5f4" }}>
                  <td className="small muted">{r.id ? <Link href={`/pricing/items/${r.id}`} title="Details & history">{i + 1}</Link> : `${i + 1}*`}</td>
                  <td>{inp("sku")}</td>
                  <td>{inp("name")}</td>
                  <td>
                    <select id={cell(i, "category")} className="sheet-input" value={r.category} disabled={ro} onChange={(e) => set(i, { category: e.target.value })} onKeyDown={(e) => onKey(e, i, "category")} onPaste={(e) => editable && onPaste(e, i, "category")}>
                      {categories.map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}
                    </select>
                  </td>
                  <td>{inp("brand")}</td>
                  <td>{inp("unit")}</td>
                  <td>{inp("pack", { placeholder: "e.g. 305 m", style: parsePack(r.pack) === "bad" ? { background: "#fee2e2" } : undefined })}</td>
                  <td>
                    <input
                      id={cell(i, "standardCost")}
                      className="sheet-input"
                      inputMode="decimal"
                      readOnly={ro}
                      style={{ textAlign: "right", ...(badCost.includes(i) ? { background: "#fee2e2" } : {}) }}
                      value={costText[i] ?? (r.standardCost === null ? "" : String(r.standardCost))}
                      onChange={(e) => {
                        const t = e.target.value;
                        setCostText((x) => ({ ...x, [i]: t }));
                        const n = parseCost(t);
                        if (n !== "bad") set(i, { standardCost: n });
                      }}
                      onKeyDown={(e) => onKey(e, i, "standardCost")}
                      onPaste={(e) => editable && onPaste(e, i, "standardCost")}
                    />
                  </td>
                  <td className="num small">
                    {r.priceSource && r.priceInUse !== null ? (
                      <>
                        <b>{currency} {r.priceInUse.toLocaleString("en-PH", { minimumFractionDigits: 2 })}</b>
                        <div className="muted">{r.priceSource === "SUPPLIER" ? "supplier" : "standard"}{r.outdated ? <span className="text-amber-700"> · re-select</span> : ""}</div>
                      </>
                    ) : (
                      <span className="badge warn">no price</span>
                    )}
                  </td>
                  <td>{inp("notes")}</td>
                  <td>{inp("specs", { title: r.specs })}</td>
                  <td style={{ textAlign: "center" }}><input type="checkbox" checked={r.active} disabled={ro} onChange={(e) => set(i, { active: e.target.checked })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <style>{`
        .grid-sheet td { padding: 0 !important; border-bottom: 1px solid #eee; border-right: 1px solid #f1f1f1; }
        .grid-sheet td.small, .grid-sheet td.num { padding: 4px 8px !important; }
        .grid-sheet th { position: sticky; top: 0; }
        .sheet-input { border: 0 !important; border-radius: 0 !important; background: transparent !important; box-shadow: none !important; padding: 7px 8px !important; width: 100%; min-height: 34px; font-size: 13px; }
        .sheet-input:focus { outline: 2px solid #84cc16 !important; outline-offset: -2px; background: #fff !important; }
      `}</style>
      {editable && <p className="small muted" style={{ marginTop: 8 }}>Changed rows are highlighted. Saving records every standard-cost change in the price history. Supplier prices are managed under Suppliers and Comparison.</p>}
    </form>
  );
}
