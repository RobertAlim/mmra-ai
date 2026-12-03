/** Labels for where each technical value came from (shared by server and client components). */
export const SOURCE_LABEL: Record<string, { label: string; tone: string }> = {
  TECHNICIAN_DATA: { label: "technician data", tone: "ok" },
  CALCULATED: { label: "calculated", tone: "" },
  AI_SUGGESTION: { label: "AI suggestion – verify", tone: "warn" },
  SUPERVISOR: { label: "supervisor", tone: "mute" },
};
