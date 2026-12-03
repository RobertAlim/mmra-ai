import { PhasePlaceholder } from "@/components/shell/PhasePlaceholder";
import { enforceRoute } from "@/lib/auth";

export default async function InspectionsPage() {
  await enforceRoute();
  return (
    <PhasePlaceholder
      title="Site Inspections"
      phase={3}
      intent={[
        "Mobile-first inspection forms for physical and remote inspections: buildings, floors, rooms and outdoor areas with measurements.",
        "2D floor-plan drawing (rooms, dimensions, camera / NVR / switch / outlet icons, cable routes, undo/redo) and image annotation that never modifies the original upload.",
        "Technician-entered cable measurements with allowances shown separately and automatic totals per camera, area, building and cable type.",
        "Equipment, storage and backup-power assessments; photo, video, PDF and voice-note uploads to Cloudflare R2.",
        "Offline entry with autosave, queued uploads, sync indicators and conflict resolution – nothing unsynchronized is discarded.",
        "Statuses: Draft → In Progress → Submitted → AI Analysis → For Technical Validation → Returned for Revision / Validated.",
      ]}
      affects={[
        "Projects move to “Site Inspection” automatically when an inspection starts, and the dashboard KPI switches to counting inspection records.",
        "Technicians will see only their assigned inspections; no pricing is ever shown to them.",
      ]}
    />
  );
}
