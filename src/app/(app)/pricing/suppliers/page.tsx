import { PhasePlaceholder } from "@/components/shell/PhasePlaceholder";
import { enforceRoute } from "@/lib/auth";

export default async function SuppliersPage() {
  await enforceRoute();
  return (
    <PhasePlaceholder
      title="Suppliers & Price Comparison"
      phase={5}
      intent={[
        "Spreadsheet-style editing of standard items (category, unit, standard unit cost, notes, active).",
        "Supplier management and supplier prices – multiple suppliers per item with side-by-side comparison.",
        "The owner picks the supplier or standard price per item; nothing is purchased automatically.",
        "Full price history; issued quotations keep their original prices (immutable snapshots).",
      ]}
      affects={[
        "Replaces today's single “supplier cost” per product in Items & prices; existing products are migrated to items + supplier prices.",
        "The Quotation Agent will flag any BOM item without a selected price instead of estimating one.",
      ]}
    />
  );
}
