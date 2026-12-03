import { saveInspectionSettingsAction } from "@/app/actions/inspections";
import { saveTechnicalSettingsAction } from "@/app/actions/technical";
import { saveAiAction, saveCommsAction, saveCompanyAction, savePricingAction } from "@/app/actions/settings";
import { SubmitButton } from "@/components/SubmitButton";
import { Field, Flash, PageHeader, Tabs } from "@/components/ui";
import { CHANNELS, MODEL_TIERS } from "@/lib/constants";
import { emailDriver, transportStatus } from "@/lib/comms/transports";
import { r2Configured, storagePrefix } from "@/lib/storage/r2";
import { getSetting } from "@/lib/settings";
import { enforceRoute } from "@/lib/auth";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await enforceRoute();
  const sp = await searchParams;
  const tab = ["ai", "pricing", "comms", "inspection", "technical"].includes(sp.tab) ? sp.tab : "company";
  const [company, ai, pricing, comms, followups, sales, inspection, technical] = await Promise.all([
    getSetting("company"),
    getSetting("ai"),
    getSetting("pricing"),
    getSetting("comms"),
    getSetting("followups"),
    getSetting("sales"),
    getSetting("inspection"),
    getSetting("technical"),
  ]);
  const status = transportStatus();
  let storagePathLabel: string;
  try {
    storagePathLabel = storagePrefix();
  } catch (e) {
    storagePathLabel = e instanceof Error ? e.message : String(e);
  }
  const v = (n: number | null) => (n === null ? "" : n);

  return (
    <>
      <PageHeader title="Settings" sub="Company profile, AI providers & cost controls, pricing rules, communication authorization" />
      <Flash sp={sp} />
      <Tabs
        active={tab}
        items={[
          { key: "company", label: "Company", href: "/settings" },
          { key: "ai", label: "AI providers & costs", href: "/settings?tab=ai" },
          { key: "pricing", label: "Pricing", href: "/settings?tab=pricing" },
          { key: "comms", label: "Communications & follow-ups", href: "/settings?tab=comms" },
          { key: "inspection", label: "Inspections", href: "/settings?tab=inspection" },
          { key: "technical", label: "Technical design", href: "/settings?tab=technical" },
        ]}
      />

      {tab === "company" && (
        <div className="card">
          <h2>Integrations</h2>
          <table>
            <tbody>
              <tr>
                <td>Email</td>
                <td>{status.EMAIL.configured ? <span className="badge ok">configured</span> : <span className="badge mute">not configured</span>}</td>
                <td className="small">Driver: <b>{emailDriver()}</b> · {status.EMAIL.detail}</td>
              </tr>
              <tr>
                <td>File storage (Cloudflare R2)</td>
                <td>{r2Configured() ? <span className="badge ok">configured</span> : <span className="badge mute">not configured</span>}</td>
                <td className="small">Path: <code>{storagePathLabel}</code> · bucket {process.env.R2_BUCKET || "—"}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {tab === "company" && (
        <form action={saveCompanyAction} className="card">
          <div className="grid g3">
            <Field label="Company name"><input name="name" defaultValue={company.name} /></Field>
            <Field label="Tagline"><input name="tagline" defaultValue={company.tagline} /></Field>
            <Field label="TIN"><input name="tin" defaultValue={company.tin} /></Field>
            <Field label="Address"><input name="address" defaultValue={company.address} /></Field>
            <Field label="Phone"><input name="phone" defaultValue={company.phone} /></Field>
            <Field label="Email"><input name="email" defaultValue={company.email} /></Field>
            <Field label="Website"><input name="website" defaultValue={company.website} /></Field>
            <Field label="Currency"><input name="currency" defaultValue={company.currency} /></Field>
            <Field label="Timezone"><input name="timezone" defaultValue={company.timezone} /></Field>
          </div>
          <SubmitButton>Save</SubmitButton>
        </form>
      )}

      {tab === "ai" && (
        <form action={saveAiAction} className="card">
          <p className="small muted">API keys live in .env (ANTHROPIC_API_KEY / OPENAI_API_KEY). AI_PROVIDER in .env overrides the provider below.</p>
          <div className="grid g4">
            <Field label="Provider"><select name="provider" defaultValue={ai.provider}><option value="anthropic">Anthropic</option><option value="openai">OpenAI</option></select></Field>
            <Field label="Max output tokens"><input name="maxOutputTokens" type="number" defaultValue={ai.maxOutputTokens} /></Field>
            <Field label="Monthly budget (0 = off)" hint="Agents stop calling AI when reached"><input name="monthlyBudget" type="number" step="0.01" defaultValue={ai.monthlyBudget} /></Field>
            <Field label="Cost currency"><input name="costCurrency" defaultValue={ai.costCurrency} /></Field>
          </div>
          <h3>Models per tier</h3>
          <table>
            <thead><tr><th>Provider</th>{MODEL_TIERS.map((t) => <th key={t}>{t}</th>)}</tr></thead>
            <tbody>
              {(["anthropic", "openai"] as const).map((p) => (
                <tr key={p}>
                  <td>{p}</td>
                  {MODEL_TIERS.map((t) => <td key={t}><input name={`model:${p}:${t}`} defaultValue={ai.models[p][t]} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
          <h3 style={{ marginTop: 14 }}>Tier per type of work (cost optimization)</h3>
          <div className="grid g4">
            {Object.entries(ai.purposeTiers).map(([purpose, tier]) => (
              <Field key={purpose} label={purpose.replaceAll("_", " ")}>
                <select name={`purpose:${purpose}`} defaultValue={tier}>{MODEL_TIERS.map((t) => <option key={t}>{t}</option>)}</select>
              </Field>
            ))}
          </div>
          <SubmitButton>Save AI settings</SubmitButton>
        </form>
      )}

      {tab === "pricing" && (
        <form action={savePricingAction} className="card">
          <p className="small muted">Enter your actual company figures. Proposal generation refuses to run while any of these are blank. Product markups are set per category in Products &amp; Pricing.</p>
          <div className="grid g4">
            <Field label="VAT rate %"><input name="vatRatePct" type="number" step="0.01" defaultValue={v(pricing.vatRatePct)} /></Field>
            <Field label="Installation cost per camera"><input name="installCostPerCamera" type="number" step="0.01" defaultValue={v(pricing.installCostPerCamera)} /></Field>
            <Field label="Cabling cost per meter"><input name="cableCostPerMeter" type="number" step="0.01" defaultValue={v(pricing.cableCostPerMeter)} /></Field>
            <Field label="Mobilization cost per project"><input name="mobilizationCost" type="number" step="0.01" defaultValue={v(pricing.mobilizationCost)} /></Field>
            <Field label="Minimum margin % (warning)"><input name="minMarginPct" type="number" step="0.01" defaultValue={v(pricing.minMarginPct)} /></Field>
            <Field label="Quotation validity (days)"><input name="quoteValidityDays" type="number" defaultValue={pricing.quoteValidityDays} /></Field>
          </div>
          <Field label="Default payment terms"><input name="defaultPaymentTerms" defaultValue={pricing.defaultPaymentTerms} /></Field>
          <Field label="Default warranty terms"><input name="defaultWarrantyTerms" defaultValue={pricing.defaultWarrantyTerms} /></Field>
          <SubmitButton>Save pricing</SubmitButton>
        </form>
      )}

      {tab === "inspection" && (
        <form action={saveInspectionSettingsAction} className="card">
          <p className="small muted">Constants used by the site inspection calculators. Every result shows its formula. Check roll lengths against what your suppliers actually stock.</p>
          <Field label="Cable types" hint="One per line: KEY | Label | roll length in metres (leave the length empty for cable sold per metre)">
            <textarea name="cableTypes" rows={7} defaultValue={inspection.cableTypes.map((t) => `${t.key} | ${t.label} | ${t.rollM ?? ""}`).join("\n")} style={{ fontFamily: "ui-monospace, monospace" }} />
          </Field>
          <div className="grid g3">
            <Field label="Cable purchase waste %"><input name="purchaseWastePct" type="number" step="0.1" defaultValue={inspection.purchaseWastePct} /></Field>
            <Field label="Default power factor"><input name="powerFactor" type="number" step="0.01" defaultValue={inspection.powerFactor} /></Field>
            <Field label="Inverter efficiency (0–1)"><input name="inverterEfficiency" type="number" step="0.01" defaultValue={inspection.inverterEfficiency} /></Field>
            <Field label="UPS headroom %"><input name="upsHeadroomPct" type="number" step="1" defaultValue={inspection.upsHeadroomPct} /></Field>
            <Field label="Default battery voltage (V)"><input name="batteryVoltage" type="number" step="0.1" defaultValue={inspection.batteryVoltage} /></Field>
            <Field label="Default sketch scale (px per metre)"><input name="pxPerMeter" type="number" step="1" defaultValue={inspection.pxPerMeter} /></Field>
          </div>
          <SubmitButton>Save inspection settings</SubmitButton>
        </form>
      )}

      {tab === "technical" && (
        <form action={saveTechnicalSettingsAction} className="card">
          <p className="small muted">Standard sizes the technical calculator rounds up to, and Technical Agent options. Lists are comma-separated.</p>
          <div className="grid g3">
            <Field label="Recorder channel sizes"><input name="nvrChannelSizes" defaultValue={technical.nvrChannelSizes.join(", ")} /></Field>
            <Field label="Switch port sizes"><input name="switchPortSizes" defaultValue={technical.switchPortSizes.join(", ")} /></Field>
            <Field label="Hard-drive sizes (TB)"><input name="hddSizesTB" defaultValue={technical.hddSizesTB.join(", ")} /></Field>
            <Field label="Storage overhead %"><input name="storageOverheadPct" type="number" step="0.1" defaultValue={technical.storageOverheadPct} /></Field>
            <Field label="Expansion spare channels %"><input name="expansionPct" type="number" step="1" defaultValue={technical.expansionPct} /></Field>
            <Field label="Max copper run (m)"><input name="maxCopperRunM" type="number" step="1" defaultValue={technical.maxCopperRunM} /></Field>
            <Field label="PoE headroom %"><input name="poeHeadroomPct" type="number" step="1" defaultValue={technical.poeHeadroomPct} /></Field>
            <Field label="Work-at-height flag above (m)"><input name="workAtHeightM" type="number" step="0.1" defaultValue={technical.workAtHeightM} /></Field>
            <Field label="Photos sent to the AI (max)"><input name="maxPhotosForAi" type="number" min={0} max={20} defaultValue={technical.maxPhotosForAi} /></Field>
            <Field label="Photo detail" hint="High costs more tokens">
              <select name="photoDetail" defaultValue={technical.photoDetail}><option value="low">Low</option><option value="auto">Auto</option><option value="high">High</option></select>
            </Field>
          </div>
          <label className="check"><input type="checkbox" name="autoAnalyzeOnSubmit" defaultChecked={technical.autoAnalyzeOnSubmit} /> Queue a Technical Agent analysis automatically when an inspection is submitted</label>
          <SubmitButton>Save technical settings</SubmitButton>
        </form>
      )}

      {tab === "comms" && (
        <form action={saveCommsAction}>
          <div className="card">
            <h2>External communication authorization</h2>
            <table>
              <thead><tr><th>Channel</th><th>Integration</th><th>Enabled</th><th>Outbound AI messages need approval</th><th>AI auto-replies to inbound</th><th>Daily limit</th><th>Quiet hours</th></tr></thead>
              <tbody>
                {CHANNELS.map((c) => (
                  <tr key={c}>
                    <td><b>{c}</b></td>
                    <td className="small">{status[c].configured ? <span className="badge ok">ok</span> : <span className="badge mute">not configured</span>}</td>
                    <td><input type="checkbox" name={`${c}:enabled`} defaultChecked={comms[c].enabled} /></td>
                    <td>
                      <select name={`${c}:approvalMode`} defaultValue={comms[c].approvalMode}>
                        <option value="ALWAYS">Always</option>
                        <option value="FIRST_CONTACT">First contact only</option>
                        <option value="NEVER">Never</option>
                      </select>
                    </td>
                    <td><input type="checkbox" name={`${c}:autoReplyInbound`} defaultChecked={comms[c].autoReplyInbound} /></td>
                    <td><input type="number" name={`${c}:dailyLimit`} defaultValue={comms[c].dailyLimit} style={{ width: 90 }} /></td>
                    <td className="row"><input name={`${c}:quietStart`} defaultValue={comms[c].quietStart} style={{ width: 70 }} />–<input name={`${c}:quietEnd`} defaultValue={comms[c].quietEnd} style={{ width: 70 }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid g2">
            <div className="card">
              <h2>Follow-ups</h2>
              <Field label="Intervals between no-response follow-ups (days, comma separated)"><input name="intervalsDays" defaultValue={followups.intervalsDays.join(", ")} /></Field>
              <Field label="Maximum attempts"><input name="maxAttempts" type="number" defaultValue={followups.maxAttempts} /></Field>
              <Field label="Proposal reminders (days after sending)"><input name="proposalReminderDays" defaultValue={followups.proposalReminderDays.join(", ")} /></Field>
              <Field label="Default channel"><select name="defaultChannel" defaultValue={followups.defaultChannel}><option>EMAIL</option><option>SMS</option><option>MESSENGER</option></select></Field>
            </div>
            <div className="card">
              <h2>Sales rules</h2>
              <label className="check"><input type="checkbox" name="proposalSendRequiresApproval" defaultChecked={sales.proposalSendRequiresApproval} /> Sending a proposal requires approval</label>
              <label className="check"><input type="checkbox" name="notifyOnStrongInterest" defaultChecked={sales.notifyOnStrongInterest} /> Notify the owner on strong buying interest</label>
              <Field label="Strong-interest score threshold"><input name="strongInterestScore" type="number" defaultValue={sales.strongInterestScore} /></Field>
              <Field label="Flag leads as stale after (days)"><input name="staleLeadDays" type="number" defaultValue={sales.staleLeadDays} /></Field>
            </div>
          </div>
          <SubmitButton>Save communication rules</SubmitButton>
        </form>
      )}
    </>
  );
}
