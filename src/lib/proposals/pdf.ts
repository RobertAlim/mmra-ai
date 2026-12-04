/**
 * Renders the frozen proposal snapshot to PDF (server only, pdfkit).
 * Output is deterministic for the same snapshot (fixed document dates), so the archived SHA-256
 * can be re-verified at any time.
 */
import PDFDocument from "pdfkit";
import { money, type ProposalSnapshot } from "./template";

// Standard PDF fonts only cover WinAnsi; map common characters that are not in it.
const ASCII: Record<string, string> = { "₱": "PHP ", "≥": ">=", "≤": "<=", "≈": "~", "→": "->", "✓": "-", "•": "-", "…": "...", " ": " " };
const safe = (s: string) => s.replace(/[₱≥≤≈→✓•… ]/g, (c) => ASCII[c] ?? "").replace(/[^\x09\x0a\x0d\x20-\x7e¡-ÿ–—‘’“”€×]/g, "");

const LIME = "#65a30d";
const DARK = "#111827";
const MUTED = "#6b7280";

export async function renderProposalPdf(s: ProposalSnapshot): Promise<Buffer> {
  const fixed = new Date(s.date);
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 56, bottom: 64, left: 56, right: 56 },
    bufferPages: true,
    info: { Title: safe(`${s.number} – ${s.title}`), Author: safe(s.company.name), Subject: "CCTV proposal", CreationDate: fixed, ModDate: fixed },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  const W = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const L = doc.page.margins.left;

  // ── Cover header ──
  doc.rect(0, 0, doc.page.width, 8).fill(LIME);
  doc.fillColor(DARK).font("Helvetica-Bold").fontSize(18).text(safe(s.company.name), L, 40);
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(safe([s.company.tagline, s.company.address, s.company.phone, s.company.email, s.company.tin && `TIN ${s.company.tin}`].filter(Boolean).join("  ·  ")), { width: W });
  doc.moveDown(2);
  doc.fillColor(DARK).font("Helvetica-Bold").fontSize(22).text(safe(s.title), { width: W });
  doc.moveDown(0.3);
  doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(safe(`Proposal ${s.number}${s.revision > 1 ? ` (revision ${s.revision})` : ""}  ·  Quotation ${s.quotation.number}  ·  ${fixed.toLocaleDateString("en-PH", { year: "numeric", month: "long", day: "numeric" })}`));
  doc.moveDown(1);
  doc.fillColor(DARK).fontSize(10).font("Helvetica-Bold").text("Prepared for: ", { continued: true }).font("Helvetica").text(safe(`${s.client.contact ? `${s.client.contact}, ` : ""}${s.client.name}`));
  doc.font("Helvetica-Bold").text("Project: ", { continued: true }).font("Helvetica").text(safe(`${s.project.name} (${s.project.code})${s.project.location ? ` – ${s.project.location}` : ""}`));
  doc.moveDown(1);

  const heading = (t: string) => {
    if (doc.y > doc.page.height - 140) doc.addPage();
    doc.moveDown(0.6);
    doc.fillColor(LIME).rect(L, doc.y + 2, 3, 14).fill();
    doc.fillColor(DARK).font("Helvetica-Bold").fontSize(13).text(safe(t), L + 10, doc.y, { width: W - 10 });
    doc.moveDown(0.4);
    doc.x = L;
  };
  const para = (t: string) => {
    if (!t.trim()) return;
    doc.font("Helvetica").fontSize(10).fillColor(DARK).text(safe(t), L, doc.y, { width: W, align: "left", lineGap: 2, paragraphGap: 4 });
  };

  const q = s.quotation;
  for (const sec of s.sections) {
    heading(sec.title);
    para(sec.body);
    if (sec.auto === "PRICING") {
      // Price table
      const cols = [{ w: 24, t: "#" }, { w: W - 24 - 46 - 40 - 82 - 88, t: "Item" }, { w: 46, t: "Qty", r: true }, { w: 40, t: "Unit" }, { w: 82, t: "Unit price", r: true }, { w: 88, t: "Amount", r: true }];
      const row = (cells: string[], bold = false, fill?: string) => {
        const heights = cells.map((c, i) => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9).heightOfString(safe(c), { width: cols[i].w - 6 }));
        const h = Math.max(...heights) + 8;
        if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
        const y = doc.y;
        if (fill) doc.rect(L, y, W, h).fill(fill);
        let x = L;
        cells.forEach((c, i) => {
          doc.fillColor(DARK).font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9).text(safe(c), x + 3, y + 4, { width: cols[i].w - 6, align: cols[i].r ? "right" : "left" });
          x += cols[i].w;
        });
        doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.5).strokeColor("#e5e7eb").stroke();
        doc.y = y + h;
      };
      doc.moveDown(0.3);
      row(cols.map((c) => c.t), true, "#f3f4f6");
      q.lines.forEach((l, i) => row([String(i + 1), `${l.name}${l.specification ? `\n${l.specification.slice(0, 140)}` : ""}`, String(l.quantity), l.unit, money(l.unitPrice, ""), money(l.linePrice, "")]));
      row(["", safe(q.installationLabel), "", "", "", money(q.installationPrice, "")]);
      const total = (label: string, v: string, bold = false) => {
        if (doc.y + 18 > doc.page.height - doc.page.margins.bottom) doc.addPage();
        const y = doc.y + 3;
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 9.5).fillColor(DARK).text(safe(label), L, y, { width: W - 100, align: "right" });
        doc.text(safe(v), L + W - 98, y, { width: 95, align: "right" });
        doc.y = y + (bold ? 16 : 13);
      };
      doc.moveDown(0.3);
      if (q.discountAmount > 0) {
        total("Equipment and installation", money(q.equipmentPrice + q.installationPrice, q.currency));
        total(`Discount${q.discountReason ? ` (${q.discountReason.replace(/ \(approved by owner\)$/, "")})` : ""}`, `- ${money(q.discountAmount, q.currency)}`);
      }
      total("Subtotal", money(q.subtotal, q.currency));
      total(`VAT ${q.vatRate}%`, money(q.vatAmount, q.currency));
      total("Total", money(q.total, q.currency), true);
      doc.x = L;
      doc.moveDown(0.5);
      para(`Prices are valid until ${q.validUntil}.`);
    }
  }

  // Signature block
  if (doc.y > doc.page.height - 160) doc.addPage();
  doc.moveDown(2);
  const y = doc.y + 30;
  doc.moveTo(L, y).lineTo(L + 200, y).strokeColor(DARK).lineWidth(0.7).stroke();
  doc.moveTo(L + W - 200, y).lineTo(L + W, y).stroke();
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(safe(`For ${s.company.name}`), L, y + 4, { width: 200 });
  doc.text(safe(`Accepted by ${s.client.name} (name, signature, date)`), L + W - 200, y + 4, { width: 200 });

  // Footer with page numbers
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.height - 40;
    doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(safe(`${s.company.name}  ·  ${s.number}  ·  Page ${i + 1} of ${range.count}`), L, bottom, { width: W, align: "center", lineBreak: false });
  }
  doc.end();
  return done;
}
