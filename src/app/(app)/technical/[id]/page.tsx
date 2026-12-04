import { AlertTriangle, Info, Sparkles } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { generateQuotationAction } from "@/app/actions/quotations";
import { rerunAnalysisAction, returnReportAction, saveDesignInputsAction, validateReportAction } from "@/app/actions/technical";
import { PrintButton } from "@/components/PrintButton";
import { SubmitButton } from "@/components/SubmitButton";
import { BomEditor } from "@/components/technical/BomEditor";
import { SOURCE_LABEL } from "@/components/technical/labels";
import { Field, Flash, PageHeader } from "@/components/ui";
import { enforceRoute, hasPermission } from "@/lib/auth";
import { quotationsForProject } from "@/lib/quotations/service";
import { getSetting } from "@/lib/settings";
import { BOM_CATEGORIES, VALIDATION_CHECKLIST } from "@/lib/technical/calc";
import { getReportFor, REPORT_STATUS, TechnicalError } from "@/lib/technical/service";
import { fmtDate } from "@/lib/util";

export const maxDuration = 300; // re-running the analysis executes the Technical Agent in this request

const n = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : v.toLocaleString("en-PH", { maximumFractionDigits: d }));
const SEV: Record<string, string> = { HIGH: "bad", MEDIUM: "warn", LOW: "mute" };

export default async function TechnicalReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const user = await enforceRoute();
  const { id } = await params;
  const sp = await searchParams;
  const view = await getReportFor(user, id).catch((e) => (e instanceof TechnicalError ? null : Promise.reject(e)));
  if (!view) notFound();
  const { report: r, items, validations, calc, analysis, inputs, canEdit } = view;
  const tech = await getSetting("technical");
  const quotes = r.status === "VALIDATED" && hasPermission(user, "quotations.view") ? (await quotationsForProject(r.projectId)).filter((x) => x.technicalReportId === r.id) : [];
  const st = REPORT_STATUS[r.status];
  const warnings = calc?.checks.filter((c) => c.level === "WARNING") ?? [];
  const infos = calc?.checks.filter((c) => c.level === "INFO") ?? [];
  const canSeeProject = hasPermission(user, "projects.view");
  const hidden = (
    <>
      <input type="hidden" name="reportId" value={r.id} />
      <input type="hidden" name="version" value={r.version} />
    </>
  );

  return (
    <>
      <PageHeader title={`${r.code} – ${r.project.name}`} sub={`${r.project.code}${r.project.client ? ` · ${r.project.client.name}` : ""} · from inspection ${r.inspection.code} v${r.inspectionVersion} · revision ${r.revision}`}>
        <span className={`badge ${st?.tone ?? ""}`}>{st?.label ?? r.status}</span>
        <Link className="btn secondary no-print" href={`/inspections/${r.inspectionId}`}>Inspection</Link>
        {canSeeProject && <Link className="btn secondary no-print" href={`/projects/${r.projectId}`}>Project</Link>}
        <PrintButton label="Print" />
      </PageHeader>
      <Flash sp={sp} />

      {r.status === "FOR_VALIDATION" && (
        <div className="notice"><b>Draft.</b> Calculations are done by the application; AI content is a suggestion. Nothing here is final until a Technical Supervisor validates it.</div>
      )}
      {r.status === "VALIDATED" && (
        <div className="flash ok">Validated by {r.validatedBy?.name ?? "—"} on {r.validatedAt ? fmtDate(r.validatedAt) : "—"}. The BOM below is final and ready for quotation.</div>
      )}
      {r.status === "VALIDATED" && hasPermission(user, "quotations.view") && (
        <div className="card no-print row between">
          <span>
            <b>Quotation:</b>{" "}
            {quotes.length ? quotes.map((x) => <Link key={x.id} href={`/quotations/${x.id}`} style={{ marginRight: 8 }}>{x.number} ({x.status.toLowerCase().replace("_", " ")})</Link>) : <span className="muted">not prepared yet – the Quotation Agent picks this up automatically</span>}
          </span>
          {hasPermission(user, "quotations.manage") && !quotes.some((x) => ["DRAFT", "PENDING_APPROVAL", "REVISION_REQUESTED"].includes(x.status)) && (
            <form action={generateQuotationAction}>
              <input type="hidden" name="reportId" value={r.id} /><input type="hidden" name="back" value={`/technical/${r.id}`} />
              <SubmitButton className="small">Generate quotation</SubmitButton>
            </form>
          )}
        </div>
      )}
      {r.status === "SUPERSEDED" && <div className="notice">This report has been superseded (inspection returned or analysis re-run). It is kept for history only.</div>}
      {r.status === "FAILED" && <div className="flash error">Analysis failed: {r.aiError}</div>}

      <div className="card">
        <div className="row between">
          <h2 style={{ margin: 0 }}>Summary</h2>
          <span className="small muted">
            <Sparkles className="inline size-3.5" /> AI: {r.aiStatus.toLowerCase()}{r.aiModel ? ` · ${r.aiModel}` : ""}{r.photosAnalyzed ? ` · ${r.photosAnalyzed} photo(s)` : ""}{r.aiCost ? ` · cost ${r.aiCost.toFixed(4)}` : ""}
          </span>
        </div>
        <p style={{ marginTop: 8 }}>{r.summary}</p>
        {r.aiStatus !== "COMPLETED" && r.aiError && <p className="small text-amber-800">AI analysis not included: {r.aiError} The report is based on the calculations only.</p>}
      </div>

      {calc && (warnings.length > 0 || infos.length > 0) && (
        <div className="card">
          <h2>Checks</h2>
          <ul className="space-y-1">
            {warnings.map((c) => <li key={c.message} className="flex gap-2 text-sm text-amber-800"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{c.message}</li>)}
            {infos.map((c) => <li key={c.message} className="flex gap-2 text-sm text-neutral-600"><Info className="mt-0.5 size-4 shrink-0" />{c.message}</li>)}
          </ul>
        </div>
      )}

      {calc && (
        <div className="grid g2">
          <div className="card">
            <h2>Cameras</h2>
            <p className="small">Design count <b>{calc.cameras.basis}</b> ({calc.cameras.basisSource.toLowerCase()}) · planned {calc.cameras.planned} · on floor plans {calc.cameras.drawn} · proposed equipment {calc.cameras.proposedEquipment}</p>
            <table>
              <thead><tr><th>Area</th><th>Type</th><th className="num">Planned</th><th className="num">On plans</th></tr></thead>
              <tbody>{calc.cameras.byArea.map((a) => <tr key={a.areaId}><td>{a.area}</td><td>{a.areaType.toLowerCase()}</td><td className="num">{a.planned}</td><td className="num">{a.drawn}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="card">
            <h2>Recorder & network</h2>
            <p><b>{calc.recorder.channels ?? "—"}-channel</b> recorder ({calc.recorder.requiredChannels} channels required)</p>
            <p className="small muted">{calc.recorder.formula}</p>
            <p><b>{calc.network.switchPorts ?? "—"}-port</b> PoE switch · PoE budget {calc.network.poeBudgetWithHeadroomW !== null ? `${calc.network.poeBudgetWithHeadroomW} W` : "needs camera wattage"}</p>
            <p className="small muted">{calc.network.formula}</p>
            <p className="small">Recording bandwidth {n(calc.network.recordingMbps)} Mbps{calc.network.remoteUploadMbps !== null ? ` · remote viewing upload ≈ ${calc.network.remoteUploadMbps} Mbps` : ""}</p>
          </div>
          <div className="card">
            <h2>Storage</h2>
            <p>Required <b>{n(calc.storage.requiredTb, 3)} TB</b> ({n(calc.storage.rawTb, 3)} TB recording + {calc.storage.overheadPct}% overhead) · {calc.storage.raid === "NONE" ? "no RAID" : calc.storage.raid}</p>
            <p className="small muted">{calc.storage.formula}</p>
            {calc.storage.options.length > 0 && (
              <table>
                <thead><tr><th className="num">Drive</th><th className="num">Drives</th><th className="num">Usable</th><th /></tr></thead>
                <tbody>
                  {calc.storage.options.map((o) => (
                    <tr key={o.hddTb}><td className="num">{o.hddTb} TB</td><td className="num">{o.drives}</td><td className="num">{o.usableTb} TB</td><td>{calc.storage.selected?.hddTb === o.hddTb ? <span className="badge ok">selected</span> : null}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="card">
            <h2>Cabling & power</h2>
            <p>{calc.cabling.runs} runs · <b>{n(calc.cabling.totalM)} m</b> total · {n(calc.cabling.conduitM)} m in conduit</p>
            {calc.cabling.longRuns.length > 0 && <p className="small text-amber-800">Over {tech.maxCopperRunM} m copper: {calc.cabling.longRuns.map((l) => `${l.label} (${l.totalM} m)`).join(", ")}</p>}
            <table>
              <thead><tr><th>Cable</th><th className="num">Total</th><th className="num">Purchase</th></tr></thead>
              <tbody>{calc.cabling.purchases.map((p) => <tr key={p.cableType}><td>{p.label}</td><td className="num">{n(p.totalM)} m</td><td className="num">{n(p.purchaseM)} m</td></tr>)}</tbody>
            </table>
            <p style={{ marginTop: 8 }}>Load <b>{n(calc.power.totalW)} W</b> · UPS ≥ <b>{n(calc.power.recommendedVA, 0)} VA</b>{calc.power.hasBackupTarget ? ` · battery ${n(calc.power.batteryWh)} Wh (${n(calc.power.batteryAh)} Ah @ ${calc.power.batteryVoltage} V)` : ""}</p>
            <p className="small muted">{calc.power.formula}</p>
          </div>
        </div>
      )}

      {canEdit && (
        <form action={saveDesignInputsAction} className="card no-print">
          {hidden}
          <h2>Design inputs</h2>
          <p className="small muted">Supervisor decisions. Applying them recalculates and regenerates the calculated BOM lines you have not edited.</p>
          <div className="grid g4" style={{ gap: 10 }}>
            <Field label="Design camera count" hint="Blank = from inspection"><input name="cameraCount" type="number" min={0} defaultValue={inputs.cameraCount ?? ""} /></Field>
            <Field label="RAID">
              <select name="raid" defaultValue={inputs.raid}>
                <option value="NONE">None</option><option value="RAID1">RAID 1</option><option value="RAID5">RAID 5</option><option value="RAID6">RAID 6</option>
              </select>
            </Field>
            <Field label="Drive size" hint="Blank = fewest drives">
              <select name="hddSizeTB" defaultValue={inputs.hddSizeTB ?? ""}>
                <option value="">Automatic</option>
                {tech.hddSizesTB.map((s) => <option key={s} value={s}>{s} TB</option>)}
              </select>
            </Field>
            <Field label="PoE W per camera" hint="From the camera datasheet"><input name="poeWattsPerCamera" type="number" step="0.1" defaultValue={inputs.poeWattsPerCamera ?? ""} /></Field>
            <Field label="Switch uplink ports"><input name="uplinkPorts" type="number" min={0} max={8} defaultValue={inputs.uplinkPorts} /></Field>
            <Field label="Remote viewers"><input name="remoteViewers" type="number" min={0} defaultValue={inputs.remoteViewers ?? ""} /></Field>
            <Field label="Remote stream (kbps each)"><input name="remoteStreamKbps" type="number" min={0} defaultValue={inputs.remoteStreamKbps ?? ""} /></Field>
            <Field label="Expansion"><label className="check"><input type="checkbox" name="expandable" defaultChecked={inputs.expandable} /> Reserve {tech.expansionPct}% spare channels</label></Field>
          </div>
          <SubmitButton className="secondary">Apply design inputs</SubmitButton>
        </form>
      )}

      <div className="card">
        <div className="row between">
          <h2 style={{ margin: 0 }}>Technical bill of materials</h2>
          <span className="small muted">Quantities and specifications only – pricing is done in the quotation stage.</span>
        </div>
        <div style={{ marginTop: 10 }}>
          {canEdit ? (
            <BomEditor
              reportId={r.id}
              version={r.version}
              categories={BOM_CATEGORIES}
              reviewerNotes={r.reviewerNotes}
              initial={items.map((i) => ({ id: i.id, category: i.category, description: i.description, specification: i.specification, quantity: i.quantity, unit: i.unit, basis: i.basis, source: i.source, edited: i.edited }))}
            />
          ) : (
            <div className="overflow-x-auto">
              <table>
                <thead><tr><th>#</th><th>Category</th><th>Description</th><th>Specification</th><th className="num">Qty</th><th>Unit</th><th>Basis / source</th></tr></thead>
                <tbody>
                  {items.map((i, k) => (
                    <tr key={i.id}>
                      <td>{k + 1}</td><td className="small">{i.category.toLowerCase()}</td><td>{i.description}</td><td className="small">{i.specification}</td><td className="num">{n(i.quantity, 3)}</td><td>{i.unit}</td>
                      <td className="small"><span className={`badge ${SOURCE_LABEL[i.source]?.tone ?? ""}`}>{SOURCE_LABEL[i.source]?.label ?? i.source}</span>{i.edited && <span className="badge warn" style={{ marginLeft: 4 }}>edited</span>}<div className="muted">{i.basis}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {r.reviewerNotes && <p className="small" style={{ marginTop: 8 }}><b>Reviewer notes:</b> {r.reviewerNotes}</p>}
            </div>
          )}
        </div>
      </div>

      {r.aiStatus === "COMPLETED" && (
        <div className="card">
          <h2><Sparkles className="inline size-4 text-lime-600" /> Technical Agent analysis (draft)</h2>
          {(analysis.areaFindings ?? []).map((a) => (
            <div key={a.area} className="mb-3">
              <h3>{a.area}</h3>
              {a.observations.length > 0 && <ul className="list-disc pl-5 text-sm">{a.observations.map((o) => <li key={o}>{o}</li>)}</ul>}
              {a.cameraRecommendations.length > 0 && (
                <table className="mt-2">
                  <thead><tr><th>Camera</th><th>Type</th><th>Resolution</th><th>Mounting</th><th>Purpose</th><th>Basis</th></tr></thead>
                  <tbody>{a.cameraRecommendations.map((c, k) => <tr key={k}><td>{c.label || "—"}</td><td>{c.cameraType}</td><td>{c.resolution}</td><td>{c.mounting}</td><td className="small">{c.purpose}</td><td className="small muted">{c.basis}</td></tr>)}</tbody>
                </table>
              )}
            </div>
          ))}
          {(analysis.photoObservations ?? []).length > 0 && (
            <>
              <h3>Photo observations</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {analysis.photoObservations!.map((o) => {
                  const ph = analysis.photos?.find((p) => p.index === o.photo);
                  return (
                    <figure key={o.photo} className="rounded-lg border p-2">
                      {ph && <img src={`/api/attachments/${ph.attachmentId}`} alt={ph.caption} className="h-32 w-full rounded object-cover" />}
                      <figcaption className="small mt-1"><b>#{o.photo}</b> {ph?.caption ? `(${ph.caption}) ` : ""}{o.observation}</figcaption>
                    </figure>
                  );
                })}
              </div>
            </>
          )}
          <div className="grid g2 mt-3">
            <div>
              <h3>Recommendations</h3>
              <ul className="list-disc pl-5 text-sm">{(analysis.recommendations ?? []).map((x) => <li key={x}>{x}</li>)}</ul>
              <h3 style={{ marginTop: 10 }}>Missing information</h3>
              <ul className="list-disc pl-5 text-sm">{(analysis.missingInformation ?? []).map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
            <div>
              <h3>Risks</h3>
              <ul className="space-y-1 text-sm">{(analysis.risks ?? []).map((x, k) => <li key={k}><span className={`badge ${SEV[x.severity] ?? ""}`}>{x.severity.toLowerCase()}</span> {x.description}{x.mitigation ? <span className="muted"> – {x.mitigation}</span> : null}</li>)}</ul>
            </div>
          </div>
          {(analysis.discarded ?? []).length > 0 && (
            <details className="mt-3">
              <summary className="small">{analysis.discarded!.length} AI item(s) discarded because they did not match the inspection</summary>
              <ul className="list-disc pl-5 text-sm muted">{analysis.discarded!.map((x) => <li key={x}>{x}</li>)}</ul>
            </details>
          )}
        </div>
      )}

      {canEdit && (
        <div className="grid g2 no-print">
          <form action={validateReportAction} className="card">
            {hidden}
            <h2>Validate</h2>
            <p className="small muted">Confirm each item. Validation freezes the BOM, marks the inspection as validated and notifies the owner.</p>
            {VALIDATION_CHECKLIST.map((c) => (
              <label key={c.key} className="check" style={{ marginBottom: 6 }}><input type="checkbox" name={`check_${c.key}`} required /> {c.label}</label>
            ))}
            <Field label="Validation notes"><textarea name="notes" rows={2} /></Field>
            <SubmitButton className="ok" confirm="Validate this technical report? The BOM becomes final.">Validate technical report</SubmitButton>
          </form>
          <div className="space-y-4">
            <form action={returnReportAction} className="card">
              {hidden}
              <h2>Return to technician</h2>
              <Field label="What must be re-checked on site?"><textarea name="instructions" rows={2} required minLength={5} /></Field>
              <SubmitButton className="secondary">Return inspection for revision</SubmitButton>
            </form>
            <form action={rerunAnalysisAction} className="card">
              {hidden}
              <h2>Re-run analysis</h2>
              <Field label="Reason"><input name="notes" /></Field>
              <SubmitButton className="secondary" confirm="Discard this draft (including your BOM edits) and run a new analysis?">Re-run Technical Agent</SubmitButton>
            </form>
          </div>
        </div>
      )}

      {validations.length > 0 && (
        <div className="card">
          <h2>Decision history</h2>
          <ul className="timeline">
            {validations.map((v) => (
              <li key={v.id}><div className="small muted">{fmtDate(v.createdAt)} · {v.userLabel}</div><b>{v.decision.replaceAll("_", " ").toLowerCase()}</b>{v.notes ? ` – ${v.notes}` : ""}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
