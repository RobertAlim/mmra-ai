import { PhasePlaceholder } from "@/components/shell/PhasePlaceholder";
import { enforceRoute } from "@/lib/auth";

export default async function TechnicalPage() {
  await enforceRoute();
  return (
    <PhasePlaceholder
      title="Technical Assessments"
      phase={4}
      intent={[
        "The Technical Agent analyzes submitted inspections (including photos and floor plans) and recommends camera locations, NVR and network architecture, PoE switching, cabling and backup power.",
        "Storage and bandwidth are calculated by application code from cameras, resolution, bitrate, frame rate, compression, recording mode and retention – with the formulas shown.",
        "Every value is labelled: technician-verified, drawing-derived, AI estimate, or unverified assumption.",
        "A Technical Supervisor validates or returns the design; only then does the Technical Bill of Materials become final.",
      ]}
      affects={[
        "The current Sales Proposal flow will read the validated BOM instead of designing directly from lead requirements.",
        "Dashboard “Technical Assessments” KPI will count assessments awaiting validation.",
      ]}
    />
  );
}
