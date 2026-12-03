import { PhasePlaceholder } from "@/components/shell/PhasePlaceholder";
import { enforceRoute } from "@/lib/auth";

export default async function ProposalsPage() {
  await enforceRoute();
  return (
    <PhasePlaceholder
      title="Project Proposals"
      phase={7}
      intent={[
        "The Proposal Agent drafts a branded proposal from the approved quotation and validated technical design: company & client information, overview, objectives, scope, specifications, equipment summary, methodology, timeline, warranty, payment terms, cost summary and terms & conditions.",
        "Pricing is copied from the approved quotation and cannot be changed by the agent.",
        "PDF generation and archiving in the project record; release only after the owner's final approval.",
      ]}
      affects={["Quotations (today under Quotations) become the source document for proposals.", "Dashboard “Proposals for approval” will count PROPOSAL_RELEASE approvals."]}
    />
  );
}
