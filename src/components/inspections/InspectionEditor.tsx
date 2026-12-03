"use client";
/**
 * Mobile-first site inspection editor with offline support.
 *  - Every change is written to the device immediately (IndexedDB) and synced to the server in the background.
 *  - The server copy is never overwritten silently: a version conflict stops syncing and asks the user.
 *  - Files are queued on the device and uploaded to Cloudflare R2 when online.
 */
import { AlertTriangle, CheckCircle2, CloudOff, FileText, Image as ImageIcon, Loader2, Mic, Paperclip, Pencil, Plus, RefreshCw, Square, Trash2, Upload, Video } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { submitInspectionAction } from "@/app/actions/inspections";
import { SubmitButton } from "@/components/SubmitButton";
import { cableSummary, checkCompleteness, countCameras, powerSummary, storageSummary, type InspectionSettings } from "@/lib/inspections/calc";
import { newId, type AttachmentInfo, type Drawing, type InspectionDocument } from "@/lib/inspections/model";
import { DrawingEditor } from "./DrawingEditor";
import { F, NumInput, fmt } from "./fields";
import { downloadJson, getLocalDoc, idbAvailable, putLocalDoc, requestPersistence, type QueuedUpload } from "./offline";
import { AreasSection, CablesSection, EquipmentSection, OverviewSection, PowerSection, StorageSection, type Upd } from "./sections";
import { useUploadQueue } from "./useUploadQueue";

type SyncState = "saved" | "pending" | "saving" | "offline" | "conflict" | "error" | "readonly";
interface Conflict {
  serverVersion: number;
  serverDocument: InspectionDocument;
  savedBy: string | null;
  savedAt: string | null;
  reason: "server" | "device";
}

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "areas", label: "Areas" },
  { key: "drawings", label: "Drawings" },
  { key: "cables", label: "Cables" },
  { key: "equipment", label: "Equipment" },
  { key: "storage", label: "Storage" },
  { key: "power", label: "Power" },
  { key: "files", label: "Files" },
  { key: "review", label: "Review & submit" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export interface EditorProps {
  inspection: { id: string; code: string; status: string; version: number; canEdit: boolean; canAddFiles: boolean };
  userId: string;
  initialDocument: InspectionDocument;
  initialAttachments: AttachmentInfo[];
  settings: InspectionSettings;
  initialTab?: string;
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function InspectionEditor({ inspection, userId, initialDocument, initialAttachments, settings, initialTab }: EditorProps) {
  const ro = !inspection.canEdit;
  const [doc, setDoc] = useState(initialDocument);
  const [tab, setTab] = useState<TabKey>((TABS.find((t) => t.key === initialTab)?.key ?? "overview") as TabKey);
  const [sync, setSync] = useState<SyncState>(ro ? "readonly" : "saved");
  const [syncError, setSyncError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [lockedLocalCopy, setLockedLocalCopy] = useState<InspectionDocument | null>(null);
  const [attachments, setAttachments] = useState(initialAttachments);
  const [online, setOnline] = useState(true);

  const docRef = useRef(doc);
  const baseVersion = useRef(inspection.version);
  const dirty = useRef(false);
  const editSeq = useRef(0);
  const saving = useRef(false);
  const conflictRef = useRef<Conflict | null>(null);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ready = useRef(false);

  const persistLocal = useCallback(() => {
    if (!idbAvailable()) return Promise.resolve();
    return putLocalDoc({ inspectionId: inspection.id, userId, document: docRef.current, baseVersion: baseVersion.current, dirty: dirty.current }).catch(() => undefined);
  }, [inspection.id, userId]);

  const doSync = useCallback(
    async (force = false) => {
      if (ro || saving.current || (!dirty.current && !force) || (conflictRef.current && !force)) return;
      if (!navigator.onLine) {
        setSync("offline");
        return;
      }
      saving.current = true;
      setSync("saving");
      const seq = editSeq.current;
      const sent = docRef.current;
      try {
        const res = await fetch(`/api/inspections/${inspection.id}/document`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ document: sent, baseVersion: baseVersion.current, force }),
        });
        const body = await res.json().catch(() => ({}));
        if (res.status === 409 && body.conflict) {
          const c: Conflict = { serverVersion: body.serverVersion, serverDocument: body.serverDocument, savedBy: body.savedBy, savedAt: body.savedAt, reason: "server" };
          conflictRef.current = c;
          setConflict(c);
          setSync("conflict");
          return;
        }
        if (!res.ok) {
          setSyncError(body.error ?? `Save failed (${res.status})`);
          setSync("error");
          return;
        }
        baseVersion.current = body.version;
        setLastSaved(body.savedAt);
        if (editSeq.current === seq) dirty.current = false;
        conflictRef.current = null;
        setConflict(null);
        setSyncError("");
        await persistLocal();
        setSync(dirty.current ? "pending" : "saved");
        if (dirty.current) syncTimer.current = setTimeout(() => void doSync(), 800);
      } catch {
        setSync("offline");
      } finally {
        saving.current = false;
      }
    },
    [inspection.id, persistLocal, ro],
  );

  const set: Upd = useCallback(
    (fn) => {
      if (ro) return;
      setDoc((d) => {
        const next = fn(d);
        docRef.current = next;
        return next;
      });
      dirty.current = true;
      editSeq.current++;
      if (!conflictRef.current) setSync(navigator.onLine ? "pending" : "offline");
      if (persistTimer.current) clearTimeout(persistTimer.current);
      persistTimer.current = setTimeout(() => void persistLocal(), 300);
      if (syncTimer.current) clearTimeout(syncTimer.current);
      syncTimer.current = setTimeout(() => void doSync(), 1500);
    },
    [doSync, persistLocal, ro],
  );

  // Startup: recover unsynced work stored on this device.
  useEffect(() => {
    setOnline(navigator.onLine);
    void requestPersistence();
    (async () => {
      const local = await getLocalDoc(userId, inspection.id).catch(() => undefined);
      if (local?.dirty && !sameJson(local.document, initialDocument)) {
        if (ro) {
          setLockedLocalCopy(local.document);
        } else if (local.baseVersion === inspection.version) {
          docRef.current = local.document;
          setDoc(local.document);
          dirty.current = true;
          setSync("pending");
          void doSync();
        } else {
          docRef.current = local.document;
          setDoc(local.document);
          dirty.current = true;
          baseVersion.current = local.baseVersion;
          const c: Conflict = { serverVersion: inspection.version, serverDocument: initialDocument, savedBy: null, savedAt: null, reason: "device" };
          conflictRef.current = c;
          setConflict(c);
          setSync("conflict");
        }
      } else if (!ro) {
        await persistLocal();
      }
      ready.current = true;
    })();
    const on = () => {
      setOnline(true);
      void doSync();
    };
    const off = () => {
      setOnline(false);
      if (dirty.current) setSync("offline");
    };
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty.current && !idbAvailable()) e.preventDefault();
    };
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    window.addEventListener("beforeunload", beforeUnload);
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      window.removeEventListener("beforeunload", beforeUnload);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Flush to device storage when the page is hidden (mobile browsers may kill the tab).
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === "hidden" && dirty.current) void persistLocal();
    };
    document.addEventListener("visibilitychange", flush);
    return () => document.removeEventListener("visibilitychange", flush);
  }, [persistLocal]);

  const keepMine = () => void doSync(true);
  const useServer = () => {
    if (!conflict) return;
    downloadJson(`${inspection.code}-device-copy-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`, docRef.current);
    docRef.current = conflict.serverDocument;
    setDoc(conflict.serverDocument);
    baseVersion.current = conflict.serverVersion;
    dirty.current = false;
    conflictRef.current = null;
    setConflict(null);
    setSync("saved");
    void persistLocal();
  };

  const uploads = useUploadQueue({ inspectionId: inspection.id, userId, enabled: inspection.canAddFiles, onUploaded: (a) => setAttachments((list) => [...list.filter((x) => x.id !== a.id), a]) });
  const photoCount = attachments.filter((a) => a.kind === "image").length;
  const completeness = useMemo(() => checkCompleteness(doc, { photoCount }), [doc, photoCount]);
  const synced = sync === "saved";

  return (
    <div className="space-y-3">
      <SyncBar state={sync} error={syncError} lastSaved={lastSaved} queued={uploads.queue.length} online={online} onSaveNow={() => void doSync()} />

      {conflict && (
        <div className="card border-amber-300 bg-amber-50">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
            <div className="space-y-2">
              <b>
                {conflict.reason === "device" ? "This device has unsynced changes made before the inspection was updated elsewhere." : `Somebody else saved this inspection${conflict.savedBy ? ` (${conflict.savedBy})` : ""} while you were editing.`}
              </b>
              <p className="small" style={{ margin: 0 }}>
                Your changes are kept on this device and have not been sent. Choose which version to keep. Choosing the server version first downloads your device copy as a file, so nothing is lost.
              </p>
              <div className="row">
                <button type="button" className="small" onClick={keepMine}>Keep my version (save over server v{conflict.serverVersion})</button>
                <button type="button" className="small secondary" onClick={useServer}>Use server version</button>
                <button type="button" className="small secondary" onClick={() => downloadJson(`${inspection.code}-device-copy.json`, docRef.current)}>Download my copy</button>
              </div>
              <ConflictDiff mine={doc} theirs={conflict.serverDocument} />
            </div>
          </div>
        </div>
      )}

      {lockedLocalCopy && (
        <div className="notice">
          This device still holds unsynced changes, but the inspection is now locked ({inspection.status.replaceAll("_", " ").toLowerCase()}).{" "}
          <button type="button" className="small secondary" onClick={() => downloadJson(`${inspection.code}-unsynced-device-copy.json`, lockedLocalCopy)}>Download device copy</button>
        </div>
      )}

      <div className="no-print sticky top-0 z-10 -mx-1 overflow-x-auto bg-[var(--background)] px-1 py-1">
        <div className="tabs" style={{ flexWrap: "nowrap", margin: 0 }}>
          {TABS.map((t) => (
            <a
              key={t.key}
              href={`?tab=${t.key}`}
              className={t.key === tab ? "active" : ""}
              style={{ whiteSpace: "nowrap" }}
              onClick={(e) => {
                e.preventDefault();
                setTab(t.key);
                history.replaceState(null, "", `?tab=${t.key}`);
              }}
            >
              {t.label}
              {t.key === "files" && uploads.queue.length > 0 ? ` (${uploads.queue.length} queued)` : ""}
              {t.key === "review" && !completeness.ready ? " •" : ""}
            </a>
          ))}
        </div>
      </div>

      {tab === "overview" && <OverviewSection doc={doc} set={set} ro={ro} settings={settings} />}
      {tab === "areas" && <AreasSection doc={doc} set={set} ro={ro} settings={settings} />}
      {tab === "drawings" && <DrawingsSection doc={doc} set={set} ro={ro} settings={settings} attachments={attachments} />}
      {tab === "cables" && <CablesSection doc={doc} set={set} ro={ro} settings={settings} />}
      {tab === "equipment" && <EquipmentSection doc={doc} set={set} ro={ro} settings={settings} />}
      {tab === "storage" && <StorageSection doc={doc} set={set} ro={ro} settings={settings} />}
      {tab === "power" && <PowerSection doc={doc} set={set} ro={ro} settings={settings} />}
      {tab === "files" && (
        <FilesSection
          inspectionId={inspection.id}
          doc={doc}
          ro={ro}
          canAdd={inspection.canAddFiles}
          attachments={attachments}
          setAttachments={setAttachments}
          queue={uploads.queue}
          enqueue={uploads.enqueue}
          discard={uploads.discard}
          retry={uploads.retry}
          onAnnotate={(d) => {
            set((x) => ({ ...x, drawings: [...x.drawings, d] }));
            setTab("drawings");
            history.replaceState(null, "", `?tab=drawings&drawing=${d.id}`);
          }}
        />
      )}
      {tab === "review" && (
        <ReviewSection inspection={inspection} doc={doc} settings={settings} completeness={completeness} synced={synced} queued={uploads.queue.length} photoCount={photoCount} attachments={attachments} ro={ro} />
      )}
    </div>
  );
}

// ───────────────────────── Sync status ─────────────────────────

function SyncBar({ state, error, lastSaved, queued, online, onSaveNow }: { state: SyncState; error: string; lastSaved: string | null; queued: number; online: boolean; onSaveNow: () => void }) {
  const map: Record<SyncState, { cls: string; icon: React.ReactNode; text: string }> = {
    saved: { cls: "bg-lime-50 text-lime-900 border-lime-200", icon: <CheckCircle2 className="size-4" />, text: `All changes saved${lastSaved ? ` · ${new Date(lastSaved).toLocaleTimeString()}` : ""}` },
    pending: { cls: "bg-neutral-50 text-neutral-700 border-neutral-200", icon: <Pencil className="size-4" />, text: "Changes stored on this device – syncing shortly" },
    saving: { cls: "bg-neutral-50 text-neutral-700 border-neutral-200", icon: <Loader2 className="size-4 animate-spin" />, text: "Saving to server…" },
    offline: { cls: "bg-amber-50 text-amber-900 border-amber-200", icon: <CloudOff className="size-4" />, text: "Offline – changes are stored on this device and will sync when you are back online" },
    conflict: { cls: "bg-amber-50 text-amber-900 border-amber-300", icon: <AlertTriangle className="size-4" />, text: "Sync paused – version conflict (see below)" },
    error: { cls: "bg-red-50 text-red-800 border-red-200", icon: <AlertTriangle className="size-4" />, text: `Not saved: ${error} – your changes are kept on this device` },
    readonly: { cls: "bg-neutral-50 text-neutral-600 border-neutral-200", icon: <FileText className="size-4" />, text: "Read only" },
  };
  const m = map[state];
  return (
    <div className={`no-print flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm ${m.cls}`} role="status" aria-live="polite">
      {m.icon}
      <span>{m.text}</span>
      {!online && state !== "offline" && <span className="badge warn">offline</span>}
      {queued > 0 && <span className="badge warn">{queued} file(s) waiting to upload</span>}
      {(state === "error" || state === "offline" || state === "pending") && (
        <button type="button" className="small secondary ml-auto" onClick={onSaveNow}>
          <RefreshCw className="size-3.5" /> Sync now
        </button>
      )}
    </div>
  );
}

function ConflictDiff({ mine, theirs }: { mine: InspectionDocument; theirs: InspectionDocument }) {
  const rows: [string, number, number][] = [
    ["Areas", mine.areas.length, theirs.areas.length],
    ["Drawings", mine.drawings.length, theirs.drawings.length],
    ["Cable runs", mine.cables.length, theirs.cables.length],
    ["Equipment rows", mine.equipment.length, theirs.equipment.length],
    ["Storage profiles", mine.storage.length, theirs.storage.length],
    ["Power devices", mine.power.items.length, theirs.power.items.length],
  ];
  const changed = (["header", "areas", "drawings", "cables", "equipment", "storage", "power"] as const).filter((k) => !sameJson(mine[k], theirs[k]));
  return (
    <details>
      <summary className="small">Compare versions ({changed.length ? `differences in: ${changed.join(", ")}` : "no differences"})</summary>
      <table className="mt-2">
        <thead><tr><th>Section</th><th className="num">This device</th><th className="num">Server</th></tr></thead>
        <tbody>{rows.map(([k, a, b]) => <tr key={k}><td>{k}</td><td className="num">{a}</td><td className="num">{b}</td></tr>)}</tbody>
      </table>
    </details>
  );
}

// ───────────────────────── Drawings ─────────────────────────

function DrawingsSection({ doc, set, ro, settings, attachments }: { doc: InspectionDocument; set: Upd; ro: boolean; settings: InspectionSettings; attachments: AttachmentInfo[] }) {
  const initial = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("drawing") : null;
  const [activeId, setActiveId] = useState<string | null>(initial && doc.drawings.some((d) => d.id === initial) ? initial : doc.drawings[0]?.id ?? null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ title: "", areaId: "", size: "1000x700", pxPerMeter: settings.pxPerMeter as number | null });
  const active = doc.drawings.find((d) => d.id === activeId) ?? null;
  const onChange = useCallback((d: Drawing) => set((x) => ({ ...x, drawings: x.drawings.map((y) => (y.id === d.id ? d : y)) })), [set]);
  const patch = (p: Partial<Drawing>) => active && onChange({ ...active, ...p });
  const bg = active?.backgroundAttachmentId ? attachments.find((a) => a.id === active.backgroundAttachmentId) : null;

  const create = () => {
    const [w, h] = form.size.split("x").map(Number);
    const area = doc.areas.find((a) => a.id === form.areaId);
    const d: Drawing = { id: newId(), kind: "FLOORPLAN", title: form.title || `${area?.name ?? "Floor plan"} ${doc.drawings.length + 1}`, areaId: form.areaId || null, backgroundAttachmentId: null, width: w, height: h, pxPerMeter: form.pxPerMeter, shapes: [] };
    set((x) => ({ ...x, drawings: [...x.drawings, d] }));
    setActiveId(d.id);
    setAdding(false);
  };

  return (
    <div className="space-y-3">
      <div className="card">
        <div className="row between">
          <div className="row">
            {doc.drawings.map((d) => (
              <button key={d.id} type="button" className={`small ${d.id === activeId ? "" : "secondary"}`} onClick={() => setActiveId(d.id)}>
                {d.kind === "ANNOTATION" ? <ImageIcon className="size-3.5" /> : <Pencil className="size-3.5" />} {d.title || "Untitled"}
              </button>
            ))}
            {doc.drawings.length === 0 && <span className="muted small">No drawings yet. Sketch a floor plan, or annotate a photo from the Files tab.</span>}
          </div>
          {!ro && <button type="button" className="small" onClick={() => setAdding((v) => !v)}><Plus className="size-4" /> New floor plan</button>}
        </div>
        {adding && (
          <div className="mt-3 grid g4 items-end" style={{ gap: 10 }}>
            <F label="Title"><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Ground floor" /></F>
            <F label="Area">
              <select value={form.areaId} onChange={(e) => setForm({ ...form, areaId: e.target.value })}>
                <option value="">—</option>
                {doc.areas.map((a) => <option key={a.id} value={a.id}>{a.name || "Unnamed area"}</option>)}
              </select>
            </F>
            <F label="Canvas">
              <select value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })}>
                <option value="1000x700">Standard (1000 × 700)</option>
                <option value="1600x1000">Large (1600 × 1000)</option>
                <option value="700x1000">Portrait (700 × 1000)</option>
              </select>
            </F>
            <F label="Sketch scale (px per metre)" hint="For approximate lengths only"><NumInput value={form.pxPerMeter} min={1} onChange={(v) => setForm({ ...form, pxPerMeter: v })} /></F>
            <div className="field"><button type="button" onClick={create}>Create</button></div>
          </div>
        )}
      </div>

      {active && (
        <div className="card">
          <div className="grid g4" style={{ gap: 10 }}>
            <F label="Title"><input value={active.title} disabled={ro} onChange={(e) => patch({ title: e.target.value })} /></F>
            <F label="Area">
              <select value={active.areaId ?? ""} disabled={ro} onChange={(e) => patch({ areaId: e.target.value || null })}>
                <option value="">—</option>
                {doc.areas.map((a) => <option key={a.id} value={a.id}>{a.name || "Unnamed area"}</option>)}
              </select>
            </F>
            {active.kind === "FLOORPLAN" ? (
              <F label="Sketch scale (px / m)"><NumInput value={active.pxPerMeter} min={1} disabled={ro} onChange={(v) => patch({ pxPerMeter: v })} /></F>
            ) : (
              <F label="Photo"><span className="small">{bg ? bg.fileName : "Original photo not available"}</span></F>
            )}
            {!ro && (
              <div className="field flex items-end">
                <button
                  type="button"
                  className="small secondary"
                  onClick={() => {
                    if (!confirm(`Delete drawing “${active.title || "Untitled"}”?`)) return;
                    set((x) => ({ ...x, drawings: x.drawings.filter((d) => d.id !== active.id) }));
                    setActiveId(doc.drawings.find((d) => d.id !== active.id)?.id ?? null);
                  }}
                >
                  <Trash2 className="size-3.5 text-red-600" /> Delete drawing
                </button>
              </div>
            )}
          </div>
          <DrawingEditor drawing={active} onChange={onChange} readOnly={ro} backgroundUrl={active.backgroundAttachmentId ? `/api/attachments/${active.backgroundAttachmentId}` : null} cableTypes={settings.cableTypes} />
          <p className="small muted" style={{ marginTop: 6 }}>
            {active.kind === "ANNOTATION" ? "Marks are stored separately – the original photo is never modified." : "Sketch lengths are approximate (≈). Enter measured lengths on dimension lines and in the Cables tab."} Cameras on floor plans: {countCameras({ drawings: [active] })}.
          </p>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Files ─────────────────────────

function QueuedPreview({ u }: { u: QueuedUpload }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (u.kind !== "image") return;
    const x = URL.createObjectURL(u.blob);
    setUrl(x);
    return () => URL.revokeObjectURL(x);
  }, [u]);
  return url ? <img src={url} alt="" className="size-12 rounded object-cover" /> : <Paperclip className="size-5 text-neutral-400" />;
}

function VoiceRecorder({ onDone, disabled }: { onDone: (blob: Blob, type: string) => void; disabled: boolean }) {
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState("");
  const chunks = useRef<Blob[]>([]);
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [rec]);
  const start = async () => {
    setErr("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      chunks.current = [];
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const mime = (r.mimeType || type || "audio/webm").split(";")[0];
        onDone(new Blob(chunks.current, { type: mime }), mime);
        setRec(null);
      };
      r.start(1000);
      setSecs(0);
      setRec(r);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Microphone not available");
    }
  };
  return (
    <span className="row">
      {rec ? (
        <button type="button" className="small danger" onClick={() => rec.stop()}>
          <Square className="size-3.5" /> Stop ({Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")})
        </button>
      ) : (
        <button type="button" className="small secondary" onClick={start} disabled={disabled}>
          <Mic className="size-3.5" /> Voice note
        </button>
      )}
      {err && <span className="small text-red-700">{err}</span>}
    </span>
  );
}

function FilesSection({
  inspectionId,
  doc,
  ro,
  canAdd,
  attachments,
  setAttachments,
  queue,
  enqueue,
  discard,
  retry,
  onAnnotate,
}: {
  inspectionId: string;
  doc: InspectionDocument;
  ro: boolean;
  canAdd: boolean;
  attachments: AttachmentInfo[];
  setAttachments: (fn: (a: AttachmentInfo[]) => AttachmentInfo[]) => void;
  queue: QueuedUpload[];
  enqueue: (files: { blob: Blob; name: string; type: string }[], meta?: { caption?: string; areaId?: string | null }) => Promise<string[]>;
  discard: (id: string) => Promise<void>;
  retry: () => Promise<void>;
  onAnnotate: (d: Drawing) => void;
}) {
  const [areaId, setAreaId] = useState("");
  const [caption, setCaption] = useState("");
  const [msg, setMsg] = useState("");
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    const rejected = await enqueue([...files].map((f) => ({ blob: f, name: f.name, type: f.type })), { caption, areaId: areaId || null });
    setMsg(rejected.length ? rejected.join("; ") : `${files.length - rejected.length} file(s) added to the upload queue.`);
    setCaption("");
  };
  const patch = async (id: string, body: Record<string, unknown>) => {
    const res = await fetch(`/api/inspections/${inspectionId}/attachments/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      setMsg(b.error ?? "Could not update file (are you online?)");
      return false;
    }
    return true;
  };
  const annotate = (a: AttachmentInfo) => {
    const make = (w: number, h: number) => {
      const s = Math.min(1, 1200 / Math.max(w, h));
      onAnnotate({ id: newId(), kind: "ANNOTATION", title: `Photo – ${a.caption || a.fileName}`.slice(0, 200), areaId: a.areaId, backgroundAttachmentId: a.id, width: Math.max(100, Math.round(w * s)), height: Math.max(100, Math.round(h * s)), pxPerMeter: null, shapes: [] });
    };
    const img = new Image();
    img.onload = () => make(img.naturalWidth, img.naturalHeight);
    img.onerror = () => make(1000, 750);
    img.src = `/api/attachments/${a.id}`;
  };
  const areaName = (id: string | null) => doc.areas.find((x) => x.id === id)?.name ?? "";
  const icon = (k: string) => (k === "video" ? <Video className="size-5" /> : k === "audio" ? <Mic className="size-5" /> : k === "pdf" ? <FileText className="size-5" /> : <ImageIcon className="size-5" />);

  return (
    <div className="space-y-3">
      {canAdd && (
        <div className="card">
          <h2>Add photos, videos, documents & voice notes</h2>
          <div className="grid g3" style={{ gap: 10 }}>
            <F label="Link to area">
              <select value={areaId} onChange={(e) => setAreaId(e.target.value)}>
                <option value="">— none —</option>
                {doc.areas.map((a) => <option key={a.id} value={a.id}>{a.name || "Unnamed area"}</option>)}
              </select>
            </F>
            <F label="Caption" span={2}><input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="What does this show?" /></F>
          </div>
          <div className="row">
            <label className="btn small" style={{ margin: 0 }}>
              <Upload className="size-3.5" /> Take photo
              <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
            </label>
            <label className="btn small secondary" style={{ margin: 0 }}>
              <ImageIcon className="size-3.5" /> Photos
              <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
            </label>
            <label className="btn small secondary" style={{ margin: 0 }}>
              <Video className="size-3.5" /> Video
              <input type="file" accept="video/mp4,video/quicktime,video/webm" hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
            </label>
            <label className="btn small secondary" style={{ margin: 0 }}>
              <FileText className="size-3.5" /> PDF
              <input type="file" accept="application/pdf" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
            </label>
            <VoiceRecorder disabled={false} onDone={(blob, type) => void enqueue([{ blob, name: `voice-note-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${type.includes("mp4") ? "m4a" : type.split("/")[1]}`, type }], { caption: caption || "Voice note", areaId: areaId || null })} />
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>Limits: photos 25 MB, videos 500 MB, PDFs & voice notes 50 MB. Files are kept on this device until the upload is confirmed.</p>
          {msg && <p className="small" style={{ margin: 0 }}>{msg}</p>}
        </div>
      )}

      {queue.length > 0 && (
        <div className="card">
          <div className="row between">
            <h3 style={{ margin: 0 }}>Waiting to upload ({queue.length})</h3>
            <button type="button" className="small secondary" onClick={() => void retry()}><RefreshCw className="size-3.5" /> Retry now</button>
          </div>
          <ul className="mt-2 space-y-2">
            {queue.map((u) => (
              <li key={u.id} className="flex items-center gap-3 rounded-lg border border-neutral-200 p-2">
                <QueuedPreview u={u} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{u.fileName}</div>
                  <div className="small muted">
                    {(u.blob.size / 1024 / 1024).toFixed(1)} MB · {u.status === "uploading" ? `uploading ${u.progress}%` : u.status}
                    {u.error && <span className={u.status === "failed" ? "text-red-700" : ""}> · {u.error}</span>}
                  </div>
                  {u.status === "uploading" && <div className="mt-1 h-1.5 rounded bg-neutral-200"><div className="h-1.5 rounded bg-lime-500" style={{ width: `${u.progress}%` }} /></div>}
                </div>
                {u.status !== "uploading" && (
                  <button type="button" className="small secondary" onClick={() => confirm(`Remove “${u.fileName}” from this device without uploading?`) && void discard(u.id)} aria-label="Discard">
                    <Trash2 className="size-3.5 text-red-600" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <h3>Uploaded files ({attachments.length})</h3>
        {attachments.length === 0 && <p className="muted small">No files uploaded yet.</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {attachments.map((a) => (
            <div key={a.id} className="rounded-xl border border-neutral-200 p-2">
              <a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" className="block">
                {a.kind === "image" ? (
                  <img src={`/api/attachments/${a.id}`} alt={a.caption || a.fileName} className="h-40 w-full rounded-lg bg-neutral-100 object-cover" loading="lazy" />
                ) : (
                  <div className="flex h-40 items-center justify-center gap-2 rounded-lg bg-neutral-100 text-neutral-500">{icon(a.kind)} {a.kind}</div>
                )}
              </a>
              {a.kind === "audio" && <audio controls preload="none" src={`/api/attachments/${a.id}`} className="mt-2 w-full" />}
              <div className="mt-2 truncate text-sm font-medium" title={a.fileName}>{a.fileName}</div>
              <div className="small muted">{(a.size / 1024 / 1024).toFixed(1)} MB{areaName(a.areaId) ? ` · ${areaName(a.areaId)}` : ""}</div>
              {ro ? (
                a.caption && <div className="small">{a.caption}</div>
              ) : (
                <div className="mt-1 space-y-1">
                  <input
                    defaultValue={a.caption}
                    placeholder="Caption"
                    onBlur={async (e) => {
                      const v = e.target.value;
                      if (v !== a.caption && (await patch(a.id, { caption: v }))) setAttachments((l) => l.map((x) => (x.id === a.id ? { ...x, caption: v } : x)));
                    }}
                  />
                  <select
                    value={a.areaId ?? ""}
                    onChange={async (e) => {
                      const v = e.target.value || null;
                      if (await patch(a.id, { areaId: v })) setAttachments((l) => l.map((x) => (x.id === a.id ? { ...x, areaId: v } : x)));
                    }}
                  >
                    <option value="">— no area —</option>
                    {doc.areas.map((ar) => <option key={ar.id} value={ar.id}>{ar.name || "Unnamed area"}</option>)}
                  </select>
                  <div className="row">
                    {a.kind === "image" && <button type="button" className="small secondary" onClick={() => annotate(a)}><Pencil className="size-3.5" /> Annotate</button>}
                    <a className="btn small secondary" href={`/api/attachments/${a.id}?download=1`}>Download</a>
                    <button
                      type="button"
                      className="small secondary"
                      onClick={async () => {
                        if (doc.drawings.some((d) => d.backgroundAttachmentId === a.id) && !confirm("This photo has annotations. Remove it anyway?")) return;
                        if (confirm(`Remove “${a.fileName}”?`) && (await patch(a.id, { remove: true }))) setAttachments((l) => l.filter((x) => x.id !== a.id));
                      }}
                      aria-label="Remove"
                    >
                      <Trash2 className="size-3.5 text-red-600" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Review ─────────────────────────

function ReviewSection({
  inspection,
  doc,
  settings,
  completeness,
  synced,
  queued,
  photoCount,
  attachments,
  ro,
}: {
  inspection: EditorProps["inspection"];
  doc: InspectionDocument;
  settings: InspectionSettings;
  completeness: ReturnType<typeof checkCompleteness>;
  synced: boolean;
  queued: number;
  photoCount: number;
  attachments: AttachmentInfo[];
  ro: boolean;
}) {
  const cables = cableSummary(doc, settings);
  const storage = storageSummary(doc.storage);
  const power = powerSummary(doc.power, settings);
  const planned = doc.areas.reduce((s, a) => s + (a.plannedCameras ?? 0), 0);
  const canSubmit = !ro && completeness.ready && synced && queued === 0;
  return (
    <div className="space-y-3">
      <div className="grid g4">
        <div className="stat"><div className="label">Areas</div><div className="value">{doc.areas.length}</div><div className="hint">{planned} planned cameras · {countCameras(doc)} on plans</div></div>
        <div className="stat"><div className="label">Cable total</div><div className="value">{fmt(cables.totalM)} m</div><div className="hint">{cables.rows} runs · {fmt(cables.allowancesM)} m allowances</div></div>
        <div className="stat"><div className="label">Storage</div><div className="value">{fmt(storage.totalTb, 3)} TB</div><div className="hint">{fmt(storage.bandwidthMbps)} Mbps</div></div>
        <div className="stat"><div className="label">Power</div><div className="value">{fmt(power.totalW)} W</div><div className="hint">UPS ≥ {fmt(power.recommendedVA, 0)} VA</div></div>
      </div>
      <div className="card">
        <h2>Completeness check</h2>
        {completeness.blockers.length === 0 ? (
          <p className="flex items-center gap-1 text-green-700"><CheckCircle2 className="size-4" /> All required information is recorded.</p>
        ) : (
          <>
            <p className="small"><b>Required before submitting:</b></p>
            <ul className="list-disc pl-5 text-sm text-red-700">{completeness.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
          </>
        )}
        {completeness.warnings.length > 0 && (
          <>
            <p className="small" style={{ marginTop: 10 }}><b>Worth checking (does not block submission):</b></p>
            <ul className="list-disc pl-5 text-sm text-amber-800">{completeness.warnings.map((b) => <li key={b}>{b}</li>)}</ul>
          </>
        )}
        <p className="small muted" style={{ marginTop: 10 }}>{photoCount} photo(s) · {attachments.length} file(s) uploaded.</p>
      </div>
      <div className="card">
        <h2>Submit for technical review</h2>
        <p className="small muted">After submitting, the inspection is locked. The Technical Supervisor reviews it; it can be returned to you for revision. Validation happens in the technical analysis stage.</p>
        {!synced && !ro && <div className="notice">Wait until all changes are saved to the server.</div>}
        {queued > 0 && <div className="notice">{queued} file(s) are still waiting to upload.</div>}
        <div className="row">
          {!ro && (
            <form action={submitInspectionAction}>
              <input type="hidden" name="inspectionId" value={inspection.id} />
              <SubmitButton disabled={!canSubmit} confirm="Submit this inspection for technical review? It will be locked for editing.">Submit inspection</SubmitButton>
            </form>
          )}
          <Link className="btn secondary" href={`/inspections/${inspection.id}/report`} target="_blank">Open printable report</Link>
        </div>
      </div>
    </div>
  );
}
