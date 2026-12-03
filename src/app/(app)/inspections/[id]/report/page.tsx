/** Printable Site Inspection Report (browser “Save as PDF” produces the PDF). Contains no pricing. */
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { DrawingSvg } from "@/components/inspections/DrawingSvg";
import { PrintButton } from "@/components/PrintButton";
import { db } from "@/db";
import { projects, users } from "@/db/schema";
import { enforceRoute } from "@/lib/auth";
import { cableRowTotal, cableSummary, checkCompleteness, countCameras, powerSummary, storageSummary } from "@/lib/inspections/calc";
import { INSPECTION_CATEGORIES, INSPECTION_STATUS, MEASUREMENT_SOURCES } from "@/lib/inspections/model";
import { getInspectionFor, InspectionError, listAttachments, loadDocument } from "@/lib/inspections/service";
import { getSetting } from "@/lib/settings";
import { fmtDate } from "@/lib/util";

const n2 = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : v.toLocaleString("en-PH", { maximumFractionDigits: d }));
const src = (k: string) => MEASUREMENT_SOURCES.find((s) => s.key === k)?.label ?? "—";
const yn = (v: boolean | null) => (v === null ? "—" : v ? "Yes" : "No");

export default async function InspectionReport({ params }: { params: Promise<{ id: string }> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const found = await getInspectionFor(user, id).catch((e) => (e instanceof InspectionError ? null : Promise.reject(e)));
  if (!found) notFound();
  const { insp } = found;
  const [project, tech, doc, attachments, settings, company] = await Promise.all([
    db.query.projects.findFirst({ where: eq(projects.id, insp.projectId), with: { client: true, siteContact: true } }),
    insp.assignedTechnicianId ? db.query.users.findFirst({ where: eq(users.id, insp.assignedTechnicianId) }) : Promise.resolve(null),
    loadDocument(id),
    listAttachments(id),
    getSetting("inspection"),
    getSetting("company"),
  ]);
  const uploaded = attachments.filter((a) => a.status === "UPLOADED");
  const photos = uploaded.filter((a) => a.kind === "image");
  const cables = cableSummary(doc, settings);
  const storage = storageSummary(doc.storage);
  const power = powerSummary(doc.power, settings);
  const check = checkCompleteness(doc, { photoCount: photos.length });
  const areaName = (aid: string | null) => doc.areas.find((a) => a.id === aid)?.name ?? "—";
  const typeLabel = (k: string) => settings.cableTypes.find((t) => t.key === k)?.label ?? (k || "—");
  const h = doc.header;

  return (
    <div className="mx-auto max-w-[1000px] space-y-4 bg-white p-2 text-[13px] print:p-0">
      <div className="no-print row between">
        <span className="small muted">Use your browser&apos;s “Save as PDF” to export.</span>
        <PrintButton />
      </div>

      <header className="flex items-start justify-between border-b-2 border-neutral-900 pb-3">
        <div>
          <div className="text-lg font-bold">{company.name}</div>
          <div className="small muted">{[company.tagline, company.address, company.phone, company.email].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="text-right">
          <div className="text-xl font-bold">Site Inspection Report</div>
          <div className="font-mono">{insp.code} · v{insp.version}</div>
          <div className="small">{INSPECTION_STATUS[insp.status]?.label ?? insp.status}</div>
        </div>
      </header>

      <section className="grid grid-cols-2 gap-x-6 gap-y-1">
        <div><b>Project:</b> {project?.code} – {project?.name}</div>
        <div><b>Client:</b> {project?.client?.name ?? "—"}</div>
        <div><b>Location:</b> {project?.location || "—"}</div>
        <div><b>Site contact:</b> {project?.siteContact ? `${project.siteContact.fullName}${project.siteContact.phone ? ` (${project.siteContact.phone})` : ""}` : "—"}</div>
        <div><b>Inspection:</b> {h.inspectionType === "REMOTE" ? "Remote" : "Physical"} · {INSPECTION_CATEGORIES.find((c) => c.key === h.category)?.label ?? h.category}</div>
        <div><b>Date:</b> {h.inspectionDate || "—"}</div>
        <div><b>Technician:</b> {tech?.name ?? "—"}</div>
        <div><b>Submitted:</b> {insp.submittedAt ? fmtDate(insp.submittedAt) : "Not submitted"}</div>
        <div><b>Internet on site:</b> {yn(h.internetAvailable)}{h.internetNotes ? ` – ${h.internetNotes}` : ""}</div>
        <div><b>NVR / equipment location:</b> {h.equipmentLocation || "—"}</div>
      </section>
      {h.notes && <section><h3>General notes</h3><p style={{ whiteSpace: "pre-wrap" }}>{h.notes}</p></section>}

      <section className="grid grid-cols-4 gap-2">
        <div className="stat"><div className="label">Areas</div><div className="value">{doc.areas.length}</div><div className="hint">{doc.areas.reduce((s, a) => s + (a.plannedCameras ?? 0), 0)} planned cameras</div></div>
        <div className="stat"><div className="label">Cable (total)</div><div className="value">{n2(cables.totalM)} m</div><div className="hint">{cables.rows} runs</div></div>
        <div className="stat"><div className="label">Storage</div><div className="value">{n2(storage.totalTb, 3)} TB</div><div className="hint">{n2(storage.bandwidthMbps)} Mbps</div></div>
        <div className="stat"><div className="label">Power load</div><div className="value">{n2(power.totalW)} W</div><div className="hint">UPS ≥ {n2(power.recommendedVA, 0)} VA</div></div>
      </section>

      <section>
        <h2>1. Areas</h2>
        <table>
          <thead><tr><th>Area</th><th>Building / floor</th><th>Type</th><th className="num">L × W × H (m)</th><th className="num">Cameras</th><th>Source</th><th>Observations</th></tr></thead>
          <tbody>
            {doc.areas.map((a) => (
              <tr key={a.id}>
                <td><b>{a.name}</b>{a.description && <div className="small muted">{a.description}</div>}</td>
                <td>{[a.building, a.floor].filter(Boolean).join(" / ") || "—"}</td>
                <td>{a.areaType.toLowerCase()}</td>
                <td className="num">{n2(a.lengthM)} × {n2(a.widthM)} × {n2(a.heightM)}</td>
                <td className="num">{a.plannedCameras ?? "—"}</td>
                <td className="small">{src(a.measurementSource)}</td>
                <td className="small">{a.observations || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {doc.drawings.length > 0 && (
        <section>
          <h2>2. Drawings ({countCameras(doc)} camera positions on floor plans)</h2>
          {doc.drawings.map((d) => (
            <figure key={d.id} className="mb-4 break-inside-avoid">
              <figcaption className="mb-1 font-semibold">{d.title || "Untitled"}{d.areaId ? ` – ${areaName(d.areaId)}` : ""}{d.kind === "ANNOTATION" ? " (annotated photo)" : ""}</figcaption>
              <DrawingSvg drawing={d} backgroundUrl={d.backgroundAttachmentId ? `/api/attachments/${d.backgroundAttachmentId}` : null} style={{ width: "100%", height: "auto", border: "1px solid #e5e7eb" }} />
            </figure>
          ))}
          <p className="small muted">Drawings are sketches. Lengths marked ≈ are scaled approximations; lengths without ≈ were entered by the technician.</p>
        </section>
      )}

      <section className="break-inside-avoid">
        <h2>3. Cable measurements</h2>
        <table>
          <thead><tr><th>Camera</th><th>Area</th><th>From → To</th><th>Type</th><th className="num">Measured</th><th className="num">Vertical</th><th className="num">Loop</th><th className="num">Add&apos;l</th><th className="num">Total (m)</th><th>Conduit</th></tr></thead>
          <tbody>
            {doc.cables.map((c) => (
              <tr key={c.id}>
                <td>{c.cameraLabel || "—"}</td>
                <td>{areaName(c.areaId)}</td>
                <td className="small">{c.startPoint || "—"} → {c.destination || "—"}</td>
                <td className="small">{typeLabel(c.cableType)}</td>
                <td className="num">{n2(c.measuredM)}</td>
                <td className="num">{n2(c.verticalM)}</td>
                <td className="num">{n2(c.serviceLoopM)}</td>
                <td className="num">{n2(c.additionalM)}</td>
                <td className="num"><b>{n2(cableRowTotal(c))}</b></td>
                <td>{c.conduitRequired ? "Yes" : "No"}</td>
              </tr>
            ))}
            <tr><td colSpan={4}><b>Totals</b></td><td className="num"><b>{n2(cables.measuredM)}</b></td><td colSpan={3} className="num">allowances {n2(cables.allowancesM)}</td><td className="num"><b>{n2(cables.totalM)}</b></td><td>{n2(cables.conduitM)} m</td></tr>
          </tbody>
        </table>
        <h3 style={{ marginTop: 10 }}>Recommended purchase quantity</h3>
        <table>
          <thead><tr><th>Cable type</th><th className="num">Total (m)</th><th className="num">+ {settings.purchaseWastePct}% waste</th><th className="num">Roll</th><th className="num">Rolls</th><th className="num">Purchase (m)</th></tr></thead>
          <tbody>
            {cables.purchases.map((p) => (
              <tr key={p.cableType}><td>{typeLabel(p.cableType)}</td><td className="num">{n2(p.totalM)}</td><td className="num">{n2(p.withWasteM)}</td><td className="num">{p.rollM ? `${p.rollM} m` : "per m"}</td><td className="num">{p.rolls ?? "—"}</td><td className="num"><b>{n2(p.purchaseM)}</b></td></tr>
            ))}
          </tbody>
        </table>
        <p className="small muted">{cables.formula}</p>
      </section>

      {doc.equipment.length > 0 && (
        <section className="break-inside-avoid">
          <h2>4. Equipment</h2>
          <table>
            <thead><tr><th>Status</th><th>Category</th><th>Type</th><th className="num">Qty</th><th>Resolution</th><th>Placement</th><th>Night vision</th><th>PoE</th><th>Location / condition</th></tr></thead>
            <tbody>
              {doc.equipment.map((e) => (
                <tr key={e.id}>
                  <td>{e.status.toLowerCase()}</td><td>{e.category.replace("_", "/").toLowerCase()}</td><td>{e.cameraType.toLowerCase() || "—"}</td><td className="num">{e.quantity}</td><td>{e.resolution || "—"}</td><td>{e.placement.toLowerCase() || "—"}</td><td>{yn(e.nightVision)}</td><td>{yn(e.poe)}</td>
                  <td className="small">{[e.location, e.condition, e.notes].filter(Boolean).join(" · ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="break-inside-avoid">
        <h2>5. Recording & storage</h2>
        {doc.storage.length === 0 ? <p className="muted">Not recorded.</p> : (
          <>
            <table>
              <thead><tr><th>Profile</th><th className="num">Cameras</th><th>Resolution / codec</th><th className="num">Bitrate</th><th>Mode</th><th className="num">Retention</th><th className="num">Required</th></tr></thead>
              <tbody>
                {doc.storage.map((p, i) => {
                  const r = storage.results[i];
                  return (
                    <tr key={p.id}>
                      <td>{p.label || `Profile ${i + 1}`}<div className="small muted">{r.ok ? r.formula : `Incomplete: ${r.missing.join(", ")}`}</div></td>
                      <td className="num">{p.cameras ?? "—"}</td>
                      <td>{[p.resolution, p.codec].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="num">{p.bitrateKbps !== null ? `${n2(p.bitrateKbps, 0)} kbps` : "—"}</td>
                      <td>{p.mode === "MOTION" ? `motion ${p.activityPct ?? "?"}%` : p.mode === "SCHEDULED" ? `${p.hoursPerDay ?? "?"} h/day` : "continuous"}</td>
                      <td className="num">{p.retentionDays ?? "—"} days</td>
                      <td className="num">{r.ok ? `${n2(r.totalTb, 3)} TB` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p><b>Total: {n2(storage.totalTb, 3)} TB</b> (raw, before RAID / file-system overhead) · {n2(storage.bandwidthMbps)} Mbps recording bandwidth</p>
          </>
        )}
      </section>

      <section className="break-inside-avoid">
        <h2>6. Power & backup</h2>
        <div className="grid grid-cols-2 gap-x-6">
          <div><b>Electrical supply:</b> {doc.power.electricalSupply || "—"}</div>
          <div><b>Outlets:</b> {doc.power.outletAvailability || "—"}</div>
          <div><b>UPS required:</b> {yn(doc.power.upsRequired)}</div>
          <div><b>Backup time:</b> {doc.power.backupMinutes !== null ? `${doc.power.backupMinutes} min` : "—"}</div>
        </div>
        {doc.power.items.length > 0 && (
          <table className="mt-2">
            <thead><tr><th>Device</th><th className="num">Qty</th><th className="num">W / unit</th><th className="num">Total W</th></tr></thead>
            <tbody>
              {doc.power.items.map((i) => <tr key={i.id}><td>{i.device || "—"}</td><td className="num">{i.quantity}</td><td className="num">{n2(i.watts)}</td><td className="num">{i.watts !== null ? n2(i.watts * i.quantity) : "—"}</td></tr>)}
              <tr><td colSpan={3}><b>Total load</b></td><td className="num"><b>{n2(power.totalW)} W / {n2(power.totalVA)} VA</b></td></tr>
            </tbody>
          </table>
        )}
        <p>Suggested UPS rating: <b>{n2(power.recommendedVA, 0)} VA</b>{power.hasBackupTarget ? <> · battery energy <b>{n2(power.batteryWh)} Wh</b> ≈ <b>{n2(power.batteryAh)} Ah</b> at {power.batteryVoltage} V</> : null}</p>
        <p className="small muted">{power.formula}</p>
        {doc.power.distributionNotes && <p>{doc.power.distributionNotes}</p>}
      </section>

      {photos.length > 0 && (
        <section>
          <h2>7. Site photos</h2>
          <div className="grid grid-cols-3 gap-3">
            {photos.map((p) => (
              <figure key={p.id} className="break-inside-avoid">
                <img src={`/api/attachments/${p.id}`} alt={p.caption || p.fileName} className="h-44 w-full rounded border object-cover" />
                <figcaption className="small">{p.caption || p.fileName}{p.areaId ? ` – ${areaName(p.areaId)}` : ""}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}
      {uploaded.length > photos.length && (
        <p className="small">Other files on record: {uploaded.filter((a) => a.kind !== "image").map((a) => `${a.fileName} (${a.kind})`).join(", ")}</p>
      )}

      <section className="break-inside-avoid">
        <h2>8. Open items</h2>
        {check.blockers.length + check.warnings.length === 0 ? <p>None.</p> : (
          <ul className="list-disc pl-5">
            {check.blockers.map((b) => <li key={b} className="text-red-700">{b}</li>)}
            {check.warnings.map((b) => <li key={b}>{b}</li>)}
          </ul>
        )}
      </section>

      <section className="mt-10 grid grid-cols-2 gap-10 break-inside-avoid">
        <div><div className="h-10 border-b border-neutral-800" /><div className="small">Inspected by: {tech?.name ?? ""}</div></div>
        <div><div className="h-10 border-b border-neutral-800" /><div className="small">Reviewed by (Technical Supervisor)</div></div>
      </section>
      <footer className="small muted border-t pt-2">Generated {fmtDate(new Date())} · {insp.code} v{insp.version}. Measurements are as recorded by the inspector; this report contains no pricing.</footer>
    </div>
  );
}
