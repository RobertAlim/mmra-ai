import { submitInquiryAction } from "@/app/actions/public";
import { getSetting } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function InquiryPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const company = await getSetting("company");
  return (
    <div style={{ maxWidth: 560, margin: "40px auto", padding: "0 16px" }}>
      <div className="card">
        <h1>{company.name}</h1>
        <p className="muted">{company.tagline || "CCTV & security systems"} – tell us about your site and we&apos;ll get back to you.</p>
        {sp.sent ? (
          <div className="flash ok">Thank you! We received your inquiry and will contact you shortly.</div>
        ) : (
          <form action={submitInquiryAction}>
            {sp.error && <div className="flash error">{sp.error}</div>}
            <input type="hidden" name="c" value={sp.c ?? ""} />
            <input name="website_url" tabIndex={-1} autoComplete="off" style={{ position: "absolute", left: -9999 }} aria-hidden="true" />
            <div className="field"><label>Your name *</label><input name="name" required /></div>
            <div className="field"><label>Company (optional)</label><input name="company" /></div>
            <div className="grid g2">
              <div className="field"><label>Email</label><input name="email" type="email" /></div>
              <div className="field"><label>Mobile number</label><input name="phone" /></div>
            </div>
            <div className="grid g2">
              <div className="field"><label>Property type</label><select name="propertyType" defaultValue=""><option value="">Select…</option><option>Home</option><option>Store / retail</option><option>Office</option><option>Warehouse</option><option>School</option><option>Factory</option><option>Other</option></select></div>
              <div className="field"><label>Approx. number of cameras</label><input name="cameras" /></div>
            </div>
            <div className="field"><label>Location (city)</label><input name="location" /></div>
            <div className="field"><label>How can we help? *</label><textarea name="message" rows={5} required /></div>
            <label className="check"><input type="checkbox" name="consent" /> You may send me updates and offers from {company.name}. (Optional – we will reply to this inquiry either way.)</label>
            <p className="small muted" style={{ marginTop: 8 }}>We use your details only to respond to your inquiry. You can opt out at any time.</p>
            <button type="submit">Send inquiry</button>
          </form>
        )}
      </div>
    </div>
  );
}
