"use client";
/** Editable technical BOM (quantities & specifications only – no prices). Saved through a server action. */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { saveBomAction } from "@/app/actions/technical";
import { SubmitButton } from "@/components/SubmitButton";
import { SOURCE_LABEL } from "./labels";

export interface BomRow {
  id?: string;
  category: string;
  description: string;
  specification: string;
  quantity: number;
  unit: string;
  basis: string;
  source: string;
  edited?: boolean;
}

export function BomEditor({ reportId, version, initial, categories, reviewerNotes }: { reportId: string; version: number; initial: BomRow[]; categories: readonly string[]; reviewerNotes: string }) {
  const [rows, setRows] = useState<BomRow[]>(initial);
  const [dirty, setDirty] = useState(false);
  const up = (i: number, patch: Partial<BomRow>) => {
    setRows((r) => r.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    setDirty(true);
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const n = [...rows];
    [n[i], n[j]] = [n[j], n[i]];
    setRows(n);
    setDirty(true);
  };
  return (
    <form action={saveBomAction} onSubmit={() => setDirty(false)}>
      <input type="hidden" name="reportId" value={reportId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="items" value={JSON.stringify(rows.map(({ edited: _e, ...r }) => r))} />
      <div className="overflow-x-auto">
        <table style={{ minWidth: 1100 }}>
          <thead>
            <tr><th style={{ width: 120 }}>Category</th><th>Description</th><th>Specification</th><th className="num" style={{ width: 90 }}>Qty</th><th style={{ width: 70 }}>Unit</th><th>Basis / source</th><th style={{ width: 110 }} /></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id ?? `new-${i}`}>
                <td>
                  <select value={r.category} onChange={(e) => up(i, { category: e.target.value })}>
                    {categories.map((c) => <option key={c} value={c}>{c.replace("_", " ").toLowerCase()}</option>)}
                    {!categories.includes(r.category) && <option value={r.category}>{r.category.toLowerCase()}</option>}
                  </select>
                </td>
                <td style={{ minWidth: 240 }}><input value={r.description} onChange={(e) => up(i, { description: e.target.value })} required /></td>
                <td style={{ minWidth: 220 }}><input value={r.specification} onChange={(e) => up(i, { specification: e.target.value })} title={r.specification} /></td>
                <td><input inputMode="decimal" value={String(r.quantity)} onChange={(e) => up(i, { quantity: Number(e.target.value.replace(",", ".")) || 0 })} style={{ textAlign: "right" }} /></td>
                <td><input value={r.unit} onChange={(e) => up(i, { unit: e.target.value })} /></td>
                <td className="small" style={{ minWidth: 200 }}>
                  <span className={`badge ${SOURCE_LABEL[r.source]?.tone ?? ""}`}>{SOURCE_LABEL[r.source]?.label ?? r.source}</span>
                  {r.edited && <span className="badge warn" style={{ marginLeft: 4 }}>edited</span>}
                  <div className="muted" style={{ marginTop: 2 }}>{r.basis}</div>
                </td>
                <td>
                  <span className="flex gap-1">
                    <button type="button" className="small secondary" onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="size-3.5" /></button>
                    <button type="button" className="small secondary" onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="size-3.5" /></button>
                    <button type="button" className="small secondary" onClick={() => { setRows((x) => x.filter((_, k) => k !== i)); setDirty(true); }} aria-label="Remove"><Trash2 className="size-3.5 text-red-600" /></button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button type="button" className="small secondary" onClick={() => { setRows((r) => [...r, { category: "ACCESSORY", description: "", specification: "", quantity: 1, unit: "pc", basis: "Added by supervisor", source: "SUPERVISOR" }]); setDirty(true); }}>
          <Plus className="size-4" /> Add line
        </button>
      </div>
      <div className="field" style={{ marginTop: 10 }}>
        <label>Reviewer notes</label>
        <textarea name="reviewerNotes" defaultValue={reviewerNotes} rows={2} onChange={() => setDirty(true)} />
      </div>
      <div className="row">
        <SubmitButton>Save BOM</SubmitButton>
        {dirty && <span className="small text-amber-700">Unsaved changes</span>}
      </div>
    </form>
  );
}
