"use server";
import { requirePermission } from "@/lib/auth";
import { DEFAULT_TECHNICAL_SETTINGS } from "@/lib/technical/calc";
import { rerunAnalysis, returnReportToTechnician, runAnalysisNow, saveBom, updateDesignInputs, validateReport, VALIDATION_CHECKLIST } from "@/lib/technical/service";
import { audit } from "@/lib/security";
import { getSetting, setSetting } from "@/lib/settings";
import { backTo, bool, num, run, str } from "./helpers";

export async function runAnalysisAction(fd: FormData) {
  const user = await requirePermission("technical.validate");
  const inspectionId = str(fd, "inspectionId");
  let reportId = "";
  await run(
    backTo(fd, "/technical"),
    async () => {
      reportId = (await runAnalysisNow(user, inspectionId)).id;
    },
    () => `/technical/${reportId}?ok=${encodeURIComponent("Technical analysis completed")}`,
  );
}

export async function saveDesignInputsAction(fd: FormData) {
  const user = await requirePermission("technical.validate");
  const id = str(fd, "reportId");
  await run(`/technical/${id}`, async () => {
    await updateDesignInputs(
      user,
      id,
      {
        cameraCount: num(fd, "cameraCount"),
        expandable: bool(fd, "expandable"),
        raid: str(fd, "raid") || "NONE",
        hddSizeTB: num(fd, "hddSizeTB"),
        poeWattsPerCamera: num(fd, "poeWattsPerCamera"),
        uplinkPorts: num(fd, "uplinkPorts") ?? 1,
        remoteViewers: num(fd, "remoteViewers"),
        remoteStreamKbps: num(fd, "remoteStreamKbps"),
      },
      Number(str(fd, "version")),
    );
    return "Design inputs applied – calculated BOM lines updated";
  });
}

export async function saveBomAction(fd: FormData) {
  const user = await requirePermission("technical.validate");
  const id = str(fd, "reportId");
  await run(`/technical/${id}`, async () => {
    let items: unknown;
    try {
      items = JSON.parse(str(fd, "items"));
    } catch {
      throw new Error("Invalid BOM data");
    }
    await saveBom(user, id, items, str(fd, "reviewerNotes"), Number(str(fd, "version")));
    return "BOM saved";
  });
}

export async function validateReportAction(fd: FormData) {
  const user = await requirePermission("technical.validate");
  const id = str(fd, "reportId");
  await run(`/technical/${id}`, async () => {
    const checklist = Object.fromEntries(VALIDATION_CHECKLIST.map((c) => [c.key, bool(fd, `check_${c.key}`)]));
    await validateReport(user, id, { checklist, notes: str(fd, "notes"), baseVersion: Number(str(fd, "version")) });
    return "Technical report validated – the BOM is final and the owner has been notified";
  });
}

export async function returnReportAction(fd: FormData) {
  const user = await requirePermission("technical.validate");
  const id = str(fd, "reportId");
  await run(`/technical/${id}`, async () => {
    await returnReportToTechnician(user, id, str(fd, "instructions"), Number(str(fd, "version")));
    return "Inspection returned to the technician; this report is superseded";
  });
}

export async function rerunAnalysisAction(fd: FormData) {
  const user = await requirePermission("technical.validate");
  const id = str(fd, "reportId");
  let next = "";
  await run(
    `/technical/${id}`,
    async () => {
      next = (await rerunAnalysis(user, id, str(fd, "notes"), Number(str(fd, "version")))).id;
    },
    () => `/technical/${next}?ok=${encodeURIComponent("New analysis completed")}`,
  );
}

const list = (v: string) =>
  v
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

export async function saveTechnicalSettingsAction(fd: FormData) {
  const user = await requirePermission("settings.manage");
  await run("/settings?tab=technical", async () => {
    const cur = await getSetting("technical");
    const pick = (k: string, min: number, max: number, fallback: number) => {
      const v = num(fd, k);
      if (v === null) return fallback;
      if (v < min || v > max) throw new Error(`${k} must be between ${min} and ${max}`);
      return v;
    };
    const next = {
      nvrChannelSizes: list(str(fd, "nvrChannelSizes")).length ? list(str(fd, "nvrChannelSizes")) : DEFAULT_TECHNICAL_SETTINGS.nvrChannelSizes,
      switchPortSizes: list(str(fd, "switchPortSizes")).length ? list(str(fd, "switchPortSizes")) : DEFAULT_TECHNICAL_SETTINGS.switchPortSizes,
      hddSizesTB: list(str(fd, "hddSizesTB")).length ? list(str(fd, "hddSizesTB")) : DEFAULT_TECHNICAL_SETTINGS.hddSizesTB,
      storageOverheadPct: pick("storageOverheadPct", 0, 100, cur.storageOverheadPct),
      expansionPct: pick("expansionPct", 0, 200, cur.expansionPct),
      maxCopperRunM: pick("maxCopperRunM", 10, 100, cur.maxCopperRunM),
      poeHeadroomPct: pick("poeHeadroomPct", 0, 100, cur.poeHeadroomPct),
      workAtHeightM: pick("workAtHeightM", 1, 50, cur.workAtHeightM),
      maxPhotosForAi: Math.round(pick("maxPhotosForAi", 0, 20, cur.maxPhotosForAi)),
      photoDetail: (["low", "high", "auto"].includes(str(fd, "photoDetail")) ? str(fd, "photoDetail") : cur.photoDetail) as "low" | "high" | "auto",
      autoAnalyzeOnSubmit: bool(fd, "autoAnalyzeOnSubmit"),
    };
    await setSetting("technical", next);
    await audit({ actorType: "USER", actorId: user.id, actorLabel: user.name, action: "settings.technical", detail: next });
    return "Technical settings saved";
  });
}
