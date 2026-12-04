"use client";
/** Proposal template editor: ordered sections of fixed text, automatic data or AI-drafted prose. */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { saveTemplateAction } from "@/app/actions/proposals";
import { SubmitButton } from "@/components/SubmitButton";
import type { TemplateSection } from "@/lib/proposals/template";

const AUTO_LABEL: Record<string, string> = { SITE: "Site assessment (inspection & technical report)", SCOPE: "Scope & equipment list (quotation, no prices)", PRICING: "Price table (approved quotation)", TERMS: "Payment, warranty & validity (quotation)" };

export function TemplateEditor({ id, name, description, isDefault, active, initial, placeholders }: { id: string | null; name: string; description: string; isDefault: boolean; active: boolean; initial: TemplateSection[]; placeholders: { key: string; label: string }[] }) {
  const [sections, setSections] = useState<TemplateSection[]>(initial);
  const up = (i: number, patch: Partial<TemplateSection>) => setSections((s) => s.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setSections((s) => {
      const j = i + d;
      if (j < 0 || j >= s.length) return s;
      const n = [...s];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  return (
    <form action={saveTemplateAction} className="space-y-3">
      <input type="hidden" name="templateId" value={id ?? ""} />
      <input type="hidden" name="sections" value={JSON.stringify(sections)} />
      <div className="card">
        <div className="grid g2" style={{ gap: 10 }}>
          <div className="field"><label>Template name</label><input name="name" defaultValue={name} required /></div>
          <div className="field"><label>Description</label><input name="description" defaultValue={description} /></div>
        </div>
        <div className="row">
          <label className="check"><input type="checkbox" name="isDefault" defaultChecked={isDefault} /> Default template (used by the Proposal Agent)</label>
          <label className="check"><input type="checkbox" name="active" defaultChecked={active} /> Active</label>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Placeholders for text sections: {placeholders.map((p) => <code key={p.key} title={p.label} style={{ marginRight: 6 }}>{`{{${p.key}}}`}</code>)}. Write <code>[[TO BE WRITTEN]]</code> where a person must fill in text before release.
        </p>
      </div>
      {sections.map((s, i) => (
        <div key={i} className="card" style={{ marginBottom: 0 }}>
          <div className="row between" style={{ marginBottom: 6 }}>
            <b>{i + 1}. {s.title || "Untitled section"}</b>
            <span className="flex gap-1">
              <button type="button" className="small secondary" onClick={() => move(i, -1)} aria-label="Up"><ArrowUp className="size-3.5" /></button>
              <button type="button" className="small secondary" onClick={() => move(i, 1)} aria-label="Down"><ArrowDown className="size-3.5" /></button>
              <button type="button" className="small secondary" onClick={() => setSections((x) => x.filter((_, k) => k !== i))} aria-label="Remove"><Trash2 className="size-3.5 text-red-600" /></button>
            </span>
          </div>
          <div className="grid g3" style={{ gap: 10 }}>
            <div className="field"><label>Title</label><input value={s.title} onChange={(e) => up(i, { title: e.target.value })} /></div>
            <div className="field"><label>Key</label><input value={s.key} onChange={(e) => up(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} /></div>
            <div className="field">
              <label>Kind</label>
              <select value={s.kind} onChange={(e) => up(i, { kind: e.target.value as TemplateSection["kind"], auto: e.target.value === "AUTO" ? s.auto ?? "SCOPE" : null })}>
                <option value="TEXT">Fixed text with placeholders</option>
                <option value="AUTO">Automatic from approved data</option>
                <option value="AI">Drafted by the Proposal Agent</option>
              </select>
            </div>
          </div>
          {s.kind === "AUTO" && (
            <div className="field">
              <label>Shows</label>
              <select value={s.auto ?? "SCOPE"} onChange={(e) => up(i, { auto: e.target.value as TemplateSection["auto"] })}>
                {Object.entries(AUTO_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          )}
          <div className="field">
            <label>{s.kind === "AI" ? "Instructions for the agent (facts only, no prices)" : s.kind === "AUTO" ? "Intro text (optional)" : "Text"}</label>
            <textarea rows={s.kind === "TEXT" ? 5 : 3} value={s.body} onChange={(e) => up(i, { body: e.target.value })} />
          </div>
        </div>
      ))}
      <div className="row">
        <button type="button" className="secondary" onClick={() => setSections((x) => [...x, { key: `section_${x.length + 1}`, title: "New section", kind: "TEXT", body: "", auto: null }])}><Plus className="size-4" /> Add section</button>
        <SubmitButton>Save template</SubmitButton>
      </div>
    </form>
  );
}
