"use client";
/** Editor sections for the site inspection form. Each section edits part of the shared document. */
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from "lucide-react";
import { cableRowTotal, cableSummary, powerSummary, storageSummary, type InspectionSettings } from "@/lib/inspections/calc";
import {
  CAMERA_TYPES,
  EQUIPMENT_CATEGORIES,
  INSPECTION_CATEGORIES,
  MEASUREMENT_SOURCES,
  newId,
  type Area,
  type Cable,
  type Equipment,
  type InspectionDocument,
  type PowerItem,
  type StorageProfile,
} from "@/lib/inspections/model";
import { F, NumInput, TriSelect, fmt } from "./fields";

export type Upd = (fn: (d: InspectionDocument) => InspectionDocument) => void;
type P = { doc: InspectionDocument; set: Upd; ro: boolean; settings: InspectionSettings };

function move<T>(arr: T[], i: number, dir: -1 | 1) {
  const j = i + dir;
  if (j < 0 || j >= arr.length) return arr;
  const out = [...arr];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

function RowTools({ ro, onUp, onDown, onCopy, onDelete }: { ro: boolean; onUp: () => void; onDown: () => void; onCopy?: () => void; onDelete: () => void }) {
  if (ro) return null;
  return (
    <span className="flex gap-1">
      <button type="button" className="small secondary" onClick={onUp} aria-label="Move up"><ArrowUp className="size-3.5" /></button>
      <button type="button" className="small secondary" onClick={onDown} aria-label="Move down"><ArrowDown className="size-3.5" /></button>
      {onCopy && <button type="button" className="small secondary" onClick={onCopy} aria-label="Duplicate"><Copy className="size-3.5" /></button>}
      <button type="button" className="small secondary" onClick={onDelete} aria-label="Delete"><Trash2 className="size-3.5 text-red-600" /></button>
    </span>
  );
}

const SourceSelect = ({ value, onChange, disabled }: { value: string; onChange: (v: Area["measurementSource"]) => void; disabled: boolean }) => (
  <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Area["measurementSource"])}>
    <option value="">Select…</option>
    {MEASUREMENT_SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
  </select>
);

// ───────────────────────── Overview ─────────────────────────

export function OverviewSection({ doc, set, ro }: P) {
  const h = doc.header;
  const hs = (patch: Partial<InspectionDocument["header"]>) => set((d) => ({ ...d, header: { ...d.header, ...patch } }));
  return (
    <div className="card">
      <h2>Inspection details</h2>
      <div className="grid g3" style={{ gap: 12 }}>
        <F label="Inspection type">
          <select value={h.inspectionType} disabled={ro} onChange={(e) => hs({ inspectionType: e.target.value as "PHYSICAL" | "REMOTE" })}>
            <option value="PHYSICAL">Physical (on site)</option>
            <option value="REMOTE">Remote (photos / video call)</option>
          </select>
        </F>
        <F label="Inspection date">
          <input type="date" value={h.inspectionDate} disabled={ro} onChange={(e) => hs({ inspectionDate: e.target.value })} />
        </F>
        <F label="Category">
          <select value={h.category} disabled={ro} onChange={(e) => hs({ category: e.target.value })}>
            {INSPECTION_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </F>
        <F label="Internet available on site">
          <TriSelect value={h.internetAvailable} disabled={ro} onChange={(v) => hs({ internetAvailable: v })} />
        </F>
        <F label="Internet details" hint="Provider, speed, router location">
          <input value={h.internetNotes} disabled={ro} onChange={(e) => hs({ internetNotes: e.target.value })} />
        </F>
        <F label="NVR / equipment location" hint="Where the recorder & switch will be installed">
          <input value={h.equipmentLocation} disabled={ro} onChange={(e) => hs({ equipmentLocation: e.target.value })} />
        </F>
      </div>
      <F label="General notes & observations">
        <textarea value={h.notes} disabled={ro} onChange={(e) => hs({ notes: e.target.value })} rows={4} />
      </F>
      {h.inspectionType === "REMOTE" && (
        <div className="notice">Remote inspection: record the source of every measurement (client-provided or remote-reported). These are flagged for technical validation.</div>
      )}
    </div>
  );
}

// ───────────────────────── Areas ─────────────────────────

export function newArea(): Area {
  return { id: newId(), name: "", building: "", floor: "", areaType: "INDOOR", lengthM: null, widthM: null, heightM: null, plannedCameras: null, description: "", observations: "", measurementSource: "" };
}

export function AreasSection({ doc, set, ro }: P) {
  const up = (i: number, patch: Partial<Area>) => set((d) => ({ ...d, areas: d.areas.map((a, k) => (k === i ? { ...a, ...patch } : a)) }));
  const totalCams = doc.areas.reduce((s, a) => s + (a.plannedCameras ?? 0), 0);
  return (
    <div className="space-y-3">
      <div className="row between">
        <span className="small muted">{doc.areas.length} area(s) · {totalCams} planned camera(s)</span>
        {!ro && (
          <button type="button" className="small" onClick={() => set((d) => ({ ...d, areas: [...d.areas, newArea()] }))}>
            <Plus className="size-4" /> Add area
          </button>
        )}
      </div>
      {doc.areas.length === 0 && <div className="card muted">No areas yet. Add each building, floor, room or outdoor area you inspect.</div>}
      {doc.areas.map((a, i) => (
        <div className="card" key={a.id}>
          <div className="row between" style={{ marginBottom: 8 }}>
            <b>{a.name || `Area ${i + 1}`}{a.building || a.floor ? <span className="small muted"> · {[a.building, a.floor].filter(Boolean).join(" / ")}</span> : null}</b>
            <RowTools
              ro={ro}
              onUp={() => set((d) => ({ ...d, areas: move(d.areas, i, -1) }))}
              onDown={() => set((d) => ({ ...d, areas: move(d.areas, i, 1) }))}
              onCopy={() => set((d) => ({ ...d, areas: [...d.areas.slice(0, i + 1), { ...a, id: newId(), name: `${a.name} (copy)` }, ...d.areas.slice(i + 1)] }))}
              onDelete={() => {
                const used = doc.cables.some((c) => c.areaId === a.id) || doc.drawings.some((dr) => dr.areaId === a.id);
                if (used && !confirm("This area is linked to cables or drawings. Remove it anyway? (Links will be cleared.)")) return;
                set((d) => ({
                  ...d,
                  areas: d.areas.filter((x) => x.id !== a.id),
                  cables: d.cables.map((c) => (c.areaId === a.id ? { ...c, areaId: null } : c)),
                  drawings: d.drawings.map((dr) => (dr.areaId === a.id ? { ...dr, areaId: null } : dr)),
                }));
              }}
            />
          </div>
          <div className="grid g4" style={{ gap: 10 }}>
            <F label="Area / room name *"><input value={a.name} disabled={ro} onChange={(e) => up(i, { name: e.target.value })} placeholder="e.g. Main lobby" /></F>
            <F label="Building"><input value={a.building} disabled={ro} onChange={(e) => up(i, { building: e.target.value })} /></F>
            <F label="Floor"><input value={a.floor} disabled={ro} onChange={(e) => up(i, { floor: e.target.value })} /></F>
            <F label="Indoor / outdoor">
              <select value={a.areaType} disabled={ro} onChange={(e) => up(i, { areaType: e.target.value as Area["areaType"] })}>
                <option value="INDOOR">Indoor</option>
                <option value="OUTDOOR">Outdoor</option>
              </select>
            </F>
            <F label="Length (m)"><NumInput value={a.lengthM} disabled={ro} onChange={(v) => up(i, { lengthM: v })} /></F>
            <F label="Width (m)"><NumInput value={a.widthM} disabled={ro} onChange={(v) => up(i, { widthM: v })} /></F>
            <F label="Ceiling / mounting height (m)"><NumInput value={a.heightM} disabled={ro} onChange={(v) => up(i, { heightM: v })} /></F>
            <F label="Planned cameras"><NumInput integer value={a.plannedCameras} disabled={ro} onChange={(v) => up(i, { plannedCameras: v })} /></F>
            <F label="Measurement source *" span={2}><SourceSelect value={a.measurementSource} disabled={ro} onChange={(v) => up(i, { measurementSource: v })} /></F>
            <F label="Description" span={2}><input value={a.description} disabled={ro} onChange={(e) => up(i, { description: e.target.value })} placeholder="Use of the area, entrances, coverage goals" /></F>
          </div>
          <F label="Observations (lighting, obstructions, mounting surfaces, risks)">
            <textarea rows={2} value={a.observations} disabled={ro} onChange={(e) => up(i, { observations: e.target.value })} />
          </F>
          {a.lengthM !== null && a.widthM !== null && <div className="small muted">Floor area: {fmt(a.lengthM * a.widthM)} m²</div>}
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── Cables ─────────────────────────

export function newCable(patch: Partial<Cable> = {}): Cable {
  return { id: newId(), cameraLabel: "", areaId: null, startPoint: "", destination: "", cableType: "", measuredM: null, verticalM: null, serviceLoopM: null, additionalM: null, conduitRequired: false, source: "", notes: "", ...patch };
}

function GroupTable({ title, rows }: { title: string; rows: { key: string; label: string; rows: number; measuredM: number; allowancesM: number; totalM: number }[] }) {
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr><th>{title}</th><th className="num">Runs</th><th className="num">Measured</th><th className="num">Allowances</th><th className="num">Total (m)</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}><td>{r.label}</td><td className="num">{r.rows}</td><td className="num">{fmt(r.measuredM)}</td><td className="num">{fmt(r.allowancesM)}</td><td className="num"><b>{fmt(r.totalM)}</b></td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CablesSection({ doc, set, ro, settings }: P) {
  const up = (i: number, patch: Partial<Cable>) => set((d) => ({ ...d, cables: d.cables.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));
  const sum = cableSummary(doc, settings);
  const typeLabel = (k: string) => settings.cableTypes.find((t) => t.key === k)?.label ?? k;
  // Cable routes drawn on floor plans that have no measurement row yet (matched by camera label).
  const existing = new Set(doc.cables.map((c) => c.cameraLabel.trim().toLowerCase()).filter(Boolean));
  const drawnRoutes = doc.drawings.flatMap((dr) => dr.shapes.filter((s) => s.type === "cable").map((s) => ({ s, dr })));
  const importable = drawnRoutes.filter(({ s }) => !s.label.trim() || !existing.has(s.label.trim().toLowerCase()));
  const importRoutes = () =>
    set((d) => ({
      ...d,
      cables: [
        ...d.cables,
        ...importable.map(({ s, dr }) =>
          newCable({ cameraLabel: s.label, areaId: dr.areaId, cableType: s.cableType, measuredM: s.measuredM, source: s.measuredM !== null ? "TECHNICIAN_MEASURED" : "", notes: `From drawing “${dr.title || "untitled"}”${s.text ? ` – ${s.text}` : ""}` }),
        ),
      ],
    }));

  return (
    <div className="space-y-3">
      <div className="card">
        <div className="row between">
          <div>
            <h2 style={{ margin: 0 }}>Cable measurements</h2>
            <p className="small muted" style={{ margin: 0 }}>One row per cable run. Enter the measured run; vertical drops, service loops and extra allowances are kept separate.</p>
          </div>
          {!ro && (
            <span className="row">
              {importable.length > 0 && <button type="button" className="small secondary" onClick={importRoutes}>Add {importable.length} route(s) from drawings</button>}
              <button type="button" className="small" onClick={() => set((d) => ({ ...d, cables: [...d.cables, newCable({ cableType: settings.cableTypes[0]?.key ?? "", areaId: d.areas[0]?.id ?? null })] }))}>
                <Plus className="size-4" /> Add cable run
              </button>
            </span>
          )}
        </div>
      </div>

      {doc.cables.map((c, i) => (
        <div className="card" key={c.id} style={{ padding: 14 }}>
          <div className="row between" style={{ marginBottom: 6 }}>
            <b>{c.cameraLabel || `Run ${i + 1}`} <span className="small muted">· total {fmt(cableRowTotal(c))} m{c.measuredM === null ? " · measured run missing" : ""}</span></b>
            <RowTools
              ro={ro}
              onUp={() => set((d) => ({ ...d, cables: move(d.cables, i, -1) }))}
              onDown={() => set((d) => ({ ...d, cables: move(d.cables, i, 1) }))}
              onCopy={() => set((d) => ({ ...d, cables: [...d.cables.slice(0, i + 1), { ...c, id: newId(), cameraLabel: "", measuredM: null }, ...d.cables.slice(i + 1)] }))}
              onDelete={() => set((d) => ({ ...d, cables: d.cables.filter((x) => x.id !== c.id) }))}
            />
          </div>
          <div className="grid g6" style={{ gap: 10 }}>
            <F label="Camera / label"><input value={c.cameraLabel} disabled={ro} onChange={(e) => up(i, { cameraLabel: e.target.value })} placeholder="C1" /></F>
            <F label="Area">
              <select value={c.areaId ?? ""} disabled={ro} onChange={(e) => up(i, { areaId: e.target.value || null })}>
                <option value="">—</option>
                {doc.areas.map((a) => <option key={a.id} value={a.id}>{a.name || "Unnamed area"}</option>)}
              </select>
            </F>
            <F label="From"><input value={c.startPoint} disabled={ro} onChange={(e) => up(i, { startPoint: e.target.value })} placeholder="Camera position" /></F>
            <F label="To"><input value={c.destination} disabled={ro} onChange={(e) => up(i, { destination: e.target.value })} placeholder="NVR / switch" /></F>
            <F label="Cable type *">
              <select value={c.cableType} disabled={ro} onChange={(e) => up(i, { cableType: e.target.value })}>
                <option value="">Select…</option>
                {settings.cableTypes.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                {c.cableType && !settings.cableTypes.some((t) => t.key === c.cableType) && <option value={c.cableType}>{c.cableType}</option>}
              </select>
            </F>
            <F label="Source">
              <select value={c.source} disabled={ro} onChange={(e) => up(i, { source: e.target.value as Cable["source"] })}>
                <option value="">Select…</option>
                {MEASUREMENT_SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </F>
            <F label="Measured run (m) *"><NumInput value={c.measuredM} disabled={ro} onChange={(v) => up(i, { measuredM: v })} /></F>
            <F label="Vertical (m)"><NumInput value={c.verticalM} disabled={ro} onChange={(v) => up(i, { verticalM: v })} /></F>
            <F label="Service loop (m)"><NumInput value={c.serviceLoopM} disabled={ro} onChange={(v) => up(i, { serviceLoopM: v })} /></F>
            <F label="Additional (m)"><NumInput value={c.additionalM} disabled={ro} onChange={(v) => up(i, { additionalM: v })} /></F>
            <F label="Conduit / raceway">
              <select value={c.conduitRequired ? "1" : "0"} disabled={ro} onChange={(e) => up(i, { conduitRequired: e.target.value === "1" })}>
                <option value="0">Not required</option>
                <option value="1">Required</option>
              </select>
            </F>
            <F label="Notes"><input value={c.notes} disabled={ro} onChange={(e) => up(i, { notes: e.target.value })} /></F>
          </div>
        </div>
      ))}

      {doc.cables.length > 0 && (
        <div className="card space-y-4">
          <div className="grid g4">
            <div className="stat"><div className="label">Measured runs</div><div className="value">{fmt(sum.measuredM)} m</div></div>
            <div className="stat"><div className="label">Allowances</div><div className="value">{fmt(sum.allowancesM)} m</div></div>
            <div className="stat"><div className="label">Total cable</div><div className="value">{fmt(sum.totalM)} m</div></div>
            <div className="stat"><div className="label">In conduit</div><div className="value">{fmt(sum.conduitM)} m</div></div>
          </div>
          {sum.missingMeasurement > 0 && <div className="notice">{sum.missingMeasurement} run(s) have no measured length and are counted as 0.</div>}
          <div>
            <h3>Recommended purchase quantity</h3>
            <div className="overflow-x-auto">
              <table>
                <thead><tr><th>Cable type</th><th className="num">Total (m)</th><th className="num">+ waste</th><th className="num">Roll</th><th className="num">Rolls</th><th className="num">Purchase (m)</th></tr></thead>
                <tbody>
                  {sum.purchases.map((p) => (
                    <tr key={p.cableType}><td>{typeLabel(p.cableType) || "Unspecified"}</td><td className="num">{fmt(p.totalM)}</td><td className="num">{fmt(p.withWasteM)}</td><td className="num">{p.rollM ? `${p.rollM} m` : "per m"}</td><td className="num">{p.rolls ?? "—"}</td><td className="num"><b>{fmt(p.purchaseM)}</b></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small muted" style={{ marginTop: 6 }}>{sum.formula} Roll sizes and waste % are set in Settings → Inspections. Confirm stock lengths with the supplier.</p>
          </div>
          <div className="grid g2">
            <GroupTable title="Per camera" rows={sum.byCamera} />
            <GroupTable title="Per area" rows={sum.byArea} />
            <GroupTable title="Per building" rows={sum.byBuilding} />
            <GroupTable title="Per cable type" rows={sum.byType.map((g) => ({ ...g, label: typeLabel(g.key) || "Unspecified" }))} />
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Equipment ─────────────────────────

export function EquipmentSection({ doc, set, ro }: P) {
  const up = (i: number, patch: Partial<Equipment>) => set((d) => ({ ...d, equipment: d.equipment.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));
  const add = (status: Equipment["status"]) =>
    set((d) => ({ ...d, equipment: [...d.equipment, { id: newId(), status, category: "CAMERA", cameraType: "", resolution: "", placement: "", nightVision: null, poe: null, quantity: 1, location: "", condition: "", notes: "" }] }));
  return (
    <div className="space-y-3">
      <div className="card row between">
        <div>
          <h2 style={{ margin: 0 }}>Equipment</h2>
          <p className="small muted" style={{ margin: 0 }}>Record existing equipment found on site and the client&apos;s requested / proposed equipment. No models or prices here – the technical team selects products later.</p>
        </div>
        {!ro && (
          <span className="row">
            <button type="button" className="small secondary" onClick={() => add("EXISTING")}><Plus className="size-4" /> Existing</button>
            <button type="button" className="small" onClick={() => add("PROPOSED")}><Plus className="size-4" /> Proposed</button>
          </span>
        )}
      </div>
      {doc.equipment.map((e, i) => (
        <div className="card" key={e.id} style={{ padding: 14 }}>
          <div className="row between" style={{ marginBottom: 6 }}>
            <b>
              <span className={`badge ${e.status === "EXISTING" ? "mute" : "ok"}`}>{e.status.toLowerCase()}</span> {e.quantity} × {e.category.replace("_", "/").toLowerCase()} {e.cameraType && `· ${e.cameraType.toLowerCase()}`}
            </b>
            <RowTools ro={ro} onUp={() => set((d) => ({ ...d, equipment: move(d.equipment, i, -1) }))} onDown={() => set((d) => ({ ...d, equipment: move(d.equipment, i, 1) }))} onDelete={() => set((d) => ({ ...d, equipment: d.equipment.filter((x) => x.id !== e.id) }))} />
          </div>
          <div className="grid g6" style={{ gap: 10 }}>
            <F label="Status">
              <select value={e.status} disabled={ro} onChange={(ev) => up(i, { status: ev.target.value as Equipment["status"] })}>
                <option value="EXISTING">Existing</option>
                <option value="PROPOSED">Proposed / requested</option>
              </select>
            </F>
            <F label="Category">
              <select value={e.category} disabled={ro} onChange={(ev) => up(i, { category: ev.target.value as Equipment["category"] })}>
                {EQUIPMENT_CATEGORIES.map((c) => <option key={c} value={c}>{c.replace("_", "/").toLowerCase()}</option>)}
              </select>
            </F>
            {e.category === "CAMERA" ? (
              <F label="Camera type">
                <select value={e.cameraType} disabled={ro} onChange={(ev) => up(i, { cameraType: ev.target.value })}>
                  <option value="">—</option>
                  {CAMERA_TYPES.map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}
                </select>
              </F>
            ) : (
              <F label="Type / description"><input value={e.cameraType} disabled={ro} onChange={(ev) => up(i, { cameraType: ev.target.value })} /></F>
            )}
            <F label="Quantity"><NumInput integer value={e.quantity} disabled={ro} onChange={(v) => up(i, { quantity: v ?? 0 })} /></F>
            <F label="Resolution / capacity"><input value={e.resolution} disabled={ro} onChange={(ev) => up(i, { resolution: ev.target.value })} placeholder="e.g. 4MP, 16ch" /></F>
            <F label="Placement">
              <select value={e.placement} disabled={ro} onChange={(ev) => up(i, { placement: ev.target.value as Equipment["placement"] })}>
                <option value="">—</option>
                <option value="INDOOR">Indoor</option>
                <option value="OUTDOOR">Outdoor</option>
              </select>
            </F>
            {e.category === "CAMERA" && (
              <>
                <F label="Night vision"><TriSelect value={e.nightVision} disabled={ro} onChange={(v) => up(i, { nightVision: v })} yes="Required" no="Not required" /></F>
                <F label="PoE"><TriSelect value={e.poe} disabled={ro} onChange={(v) => up(i, { poe: v })} /></F>
              </>
            )}
            <F label="Location"><input value={e.location} disabled={ro} onChange={(ev) => up(i, { location: ev.target.value })} /></F>
            {e.status === "EXISTING" && <F label="Condition"><input value={e.condition} disabled={ro} onChange={(ev) => up(i, { condition: ev.target.value })} placeholder="Working, faulty, to replace…" /></F>}
            <F label="Notes" span={2}><input value={e.notes} disabled={ro} onChange={(ev) => up(i, { notes: ev.target.value })} /></F>
          </div>
        </div>
      ))}
      {doc.equipment.length === 0 && <div className="card muted">No equipment recorded.</div>}
    </div>
  );
}

// ───────────────────────── Storage ─────────────────────────

export function StorageSection({ doc, set, ro }: P) {
  const up = (i: number, patch: Partial<StorageProfile>) => set((d) => ({ ...d, storage: d.storage.map((c, k) => (k === i ? { ...c, ...patch } : c)) }));
  const sum = storageSummary(doc.storage);
  return (
    <div className="space-y-3">
      <div className="card row between">
        <div>
          <h2 style={{ margin: 0 }}>Recording & storage requirement</h2>
          <p className="small muted" style={{ margin: 0 }}>One profile per group of cameras with the same settings. Use the bitrate from the camera datasheet or recorder configuration.</p>
        </div>
        {!ro && (
          <button type="button" className="small" onClick={() => set((d) => ({ ...d, storage: [...d.storage, { id: newId(), label: "", cameras: null, resolution: "", codec: "", bitrateKbps: null, fps: null, mode: "CONTINUOUS", activityPct: null, hoursPerDay: null, retentionDays: null }] }))}>
            <Plus className="size-4" /> Add profile
          </button>
        )}
      </div>
      {doc.storage.map((p, i) => {
        const r = sum.results[i];
        return (
          <div className="card" key={p.id} style={{ padding: 14 }}>
            <div className="row between" style={{ marginBottom: 6 }}>
              <b>{p.label || `Profile ${i + 1}`}</b>
              <RowTools ro={ro} onUp={() => set((d) => ({ ...d, storage: move(d.storage, i, -1) }))} onDown={() => set((d) => ({ ...d, storage: move(d.storage, i, 1) }))} onDelete={() => set((d) => ({ ...d, storage: d.storage.filter((x) => x.id !== p.id) }))} />
            </div>
            <div className="grid g6" style={{ gap: 10 }}>
              <F label="Label"><input value={p.label} disabled={ro} onChange={(e) => up(i, { label: e.target.value })} placeholder="e.g. Outdoor 4MP" /></F>
              <F label="Cameras *"><NumInput integer value={p.cameras} disabled={ro} onChange={(v) => up(i, { cameras: v })} /></F>
              <F label="Resolution"><input value={p.resolution} disabled={ro} onChange={(e) => up(i, { resolution: e.target.value })} /></F>
              <F label="Codec">
                <select value={p.codec} disabled={ro} onChange={(e) => up(i, { codec: e.target.value as StorageProfile["codec"] })}>
                  {["", "H.264", "H.265", "H.265+", "MJPEG", "OTHER"].map((c) => <option key={c} value={c}>{c || "—"}</option>)}
                </select>
              </F>
              <F label="Bitrate per camera (kbps) *"><NumInput value={p.bitrateKbps} disabled={ro} onChange={(v) => up(i, { bitrateKbps: v })} /></F>
              <F label="Frame rate (fps)"><NumInput value={p.fps} disabled={ro} onChange={(v) => up(i, { fps: v })} /></F>
              <F label="Recording mode">
                <select value={p.mode} disabled={ro} onChange={(e) => up(i, { mode: e.target.value as StorageProfile["mode"] })}>
                  <option value="CONTINUOUS">Continuous 24h</option>
                  <option value="MOTION">Motion-based</option>
                  <option value="SCHEDULED">Scheduled hours</option>
                </select>
              </F>
              {p.mode === "MOTION" && <F label="Motion activity (%) *"><NumInput value={p.activityPct} max={100} disabled={ro} onChange={(v) => up(i, { activityPct: v })} /></F>}
              {p.mode === "SCHEDULED" && <F label="Hours per day *"><NumInput value={p.hoursPerDay} max={24} disabled={ro} onChange={(v) => up(i, { hoursPerDay: v })} /></F>}
              <F label="Retention (days) *"><NumInput value={p.retentionDays} disabled={ro} onChange={(v) => up(i, { retentionDays: v })} /></F>
            </div>
            {r.ok ? (
              <div className="mt-2 rounded-lg bg-lime-50 p-2 text-sm">
                <b>{fmt(r.totalTb, 3)} TB</b> required · {fmt(r.totalGbPerDay)} GB/day · {fmt(r.bandwidthMbps)} Mbps recording bandwidth
                <div className="small muted">{r.formula}</div>
              </div>
            ) : (
              <div className="small muted mt-2">Needs: {r.missing.join(", ")}</div>
            )}
          </div>
        );
      })}
      {doc.storage.length > 0 && (
        <div className="card">
          <b>Total storage: {fmt(sum.totalTb, 3)} TB</b> · total recording bandwidth {fmt(sum.bandwidthMbps)} Mbps
          {sum.incomplete > 0 && <span className="small muted"> · {sum.incomplete} incomplete profile(s) excluded</span>}
          <p className="small muted" style={{ margin: "4px 0 0" }}>Raw requirement before RAID / file-system overhead. HDD sizing is done in the technical design.</p>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Power ─────────────────────────

export function PowerSection({ doc, set, ro, settings }: P) {
  const p = doc.power;
  const ps = (patch: Partial<typeof p>) => set((d) => ({ ...d, power: { ...d.power, ...patch } }));
  const upItem = (i: number, patch: Partial<PowerItem>) => ps({ items: p.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  const sum = powerSummary(p, settings);
  return (
    <div className="space-y-3">
      <div className="card">
        <h2>Power & backup</h2>
        <div className="grid g3" style={{ gap: 12 }}>
          <F label="Electrical supply" hint="Source, voltage, stability, breaker availability"><input value={p.electricalSupply} disabled={ro} onChange={(e) => ps({ electricalSupply: e.target.value })} /></F>
          <F label="Outlet availability"><input value={p.outletAvailability} disabled={ro} onChange={(e) => ps({ outletAvailability: e.target.value })} placeholder="Near NVR location? Outdoor outlets?" /></F>
          <F label="UPS / backup required"><TriSelect value={p.upsRequired} disabled={ro} onChange={(v) => ps({ upsRequired: v })} /></F>
          <F label="Required backup time (minutes)"><NumInput integer value={p.backupMinutes} disabled={ro} onChange={(v) => ps({ backupMinutes: v })} /></F>
          <F label={`Power factor (default ${settings.powerFactor})`}><NumInput value={p.powerFactor} min={0.3} max={1} disabled={ro} onChange={(v) => ps({ powerFactor: v })} placeholder={String(settings.powerFactor)} /></F>
          <F label={`Battery bank voltage (default ${settings.batteryVoltage} V)`}><NumInput value={p.batteryVoltage} disabled={ro} onChange={(v) => ps({ batteryVoltage: v })} placeholder={String(settings.batteryVoltage)} /></F>
        </div>
        <F label="Power distribution notes"><textarea rows={2} value={p.distributionNotes} disabled={ro} onChange={(e) => ps({ distributionNotes: e.target.value })} /></F>
      </div>
      <div className="card">
        <div className="row between" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Load (from equipment datasheets)</h3>
          {!ro && <button type="button" className="small" onClick={() => ps({ items: [...p.items, { id: newId(), device: "", quantity: 1, watts: null }] })}><Plus className="size-4" /> Add device</button>}
        </div>
        {p.items.length === 0 && <p className="muted small">No devices yet.</p>}
        {p.items.map((it, i) => (
          <div key={it.id} className="grid g4 items-end" style={{ gap: 10 }}>
            <F label="Device"><input value={it.device} disabled={ro} onChange={(e) => upItem(i, { device: e.target.value })} placeholder="e.g. PoE camera" /></F>
            <F label="Quantity"><NumInput integer value={it.quantity} disabled={ro} onChange={(v) => upItem(i, { quantity: v ?? 0 })} /></F>
            <F label="Watts per unit"><NumInput value={it.watts} disabled={ro} onChange={(v) => upItem(i, { watts: v })} /></F>
            <div className="field row">
              <span className="small muted">{it.watts !== null ? `${fmt(it.watts * it.quantity)} W` : "—"}</span>
              {!ro && <button type="button" className="small secondary" onClick={() => ps({ items: p.items.filter((x) => x.id !== it.id) })} aria-label="Remove"><Trash2 className="size-3.5 text-red-600" /></button>}
            </div>
          </div>
        ))}
        {p.items.length > 0 && (
          <div className="mt-2 grid g4">
            <div className="stat"><div className="label">Total load</div><div className="value">{fmt(sum.totalW)} W</div><div className="hint">{fmt(sum.totalVA)} VA</div></div>
            <div className="stat"><div className="label">Suggested UPS rating</div><div className="value">{fmt(sum.recommendedVA, 0)} VA</div><div className="hint">incl. {settings.upsHeadroomPct}% headroom</div></div>
            <div className="stat"><div className="label">Backup energy</div><div className="value">{sum.hasBackupTarget ? `${fmt(sum.batteryWh)} Wh` : "—"}</div><div className="hint">{sum.hasBackupTarget ? `${fmt(sum.loadWh)} Wh load` : "enter backup time"}</div></div>
            <div className="stat"><div className="label">Battery capacity</div><div className="value">{sum.hasBackupTarget ? `${fmt(sum.batteryAh)} Ah` : "—"}</div><div className="hint">at {sum.batteryVoltage} V</div></div>
          </div>
        )}
        {p.items.length > 0 && <p className="small muted" style={{ marginTop: 6 }}>{sum.formula}{sum.missingWatts ? ` ${sum.missingWatts} device(s) without wattage are counted as 0 W.` : ""}</p>}
      </div>
    </div>
  );
}
