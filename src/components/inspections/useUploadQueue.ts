"use client";
/**
 * Upload queue: files are first stored on the device (IndexedDB), then uploaded straight to Cloudflare R2
 * with a short-lived URL from the server, then confirmed. A file leaves the device queue only after the
 * server has confirmed it. Works across reloads and offline periods.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AttachmentInfo } from "@/lib/inspections/model";
import { deleteUpload, listUploads, putUpload, type QueuedUpload } from "./offline";

export function kindFor(type: string): QueuedUpload["kind"] | null {
  const t = type.split(";")[0].trim().toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t.startsWith("video/")) return "video";
  if (t === "application/pdf") return "pdf";
  if (t.startsWith("audio/")) return "audio";
  return null;
}

function putWithProgress(url: string, blob: Blob, contentType: string, onProgress: (p: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Storage upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Network error during upload (check R2 CORS settings if this persists)"));
    xhr.send(blob);
  });
}

export function useUploadQueue({ inspectionId, userId, enabled, onUploaded }: { inspectionId: string; userId: string; enabled: boolean; onUploaded: (a: AttachmentInfo) => void }) {
  const [queue, setQueue] = useState<QueuedUpload[]>([]);
  const busy = useRef(false);
  const onUploadedRef = useRef(onUploaded);
  onUploadedRef.current = onUploaded;

  const refresh = useCallback(async () => {
    try {
      setQueue((await listUploads(userId, inspectionId)).sort((a, b) => a.createdAt - b.createdAt));
    } catch {
      /* IndexedDB unavailable */
    }
  }, [userId, inspectionId]);

  const update = async (u: QueuedUpload, patch: Partial<QueuedUpload>) => {
    Object.assign(u, patch);
    await putUpload(u).catch(() => undefined);
    setQueue((q) => q.map((x) => (x.id === u.id ? { ...u } : x)));
  };

  const process = useCallback(async () => {
    if (busy.current || !enabled || (typeof navigator !== "undefined" && !navigator.onLine)) return;
    busy.current = true;
    try {
      const items = (await listUploads(userId, inspectionId)).sort((a, b) => a.createdAt - b.createdAt);
      for (const u of items) {
        if (!navigator.onLine) break;
        try {
          await update(u, { status: "uploading", error: "", progress: 0 });
          const contentType = u.contentType.split(";")[0].trim();
          const res = await fetch(`/api/inspections/${inspectionId}/attachments`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ kind: u.kind, fileName: u.fileName, contentType, size: u.blob.size, caption: u.caption, areaId: u.areaId, clientRef: u.id }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            // 503 = storage not configured / 401 = signed out: keep the file and retry later. 4xx = invalid file.
            const keep = res.status === 503 || res.status === 401 || res.status >= 500;
            await update(u, { status: keep ? "waiting" : "failed", error: body.error ?? `Upload refused (${res.status})` });
            if (res.status === 503 || res.status === 401) break;
            continue;
          }
          if (body.uploadUrl) await putWithProgress(body.uploadUrl, u.blob, contentType, (p) => setQueue((q) => q.map((x) => (x.id === u.id ? { ...x, progress: p } : x))));
          const conf = await fetch(`/api/inspections/${inspectionId}/attachments/${body.attachmentId}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
          if (!conf.ok) {
            const cb = await conf.json().catch(() => ({}));
            await update(u, { status: "waiting", error: cb.error ?? "Could not confirm upload" });
            continue;
          }
          await deleteUpload(u.id);
          setQueue((q) => q.filter((x) => x.id !== u.id));
          onUploadedRef.current({ id: body.attachmentId, kind: u.kind, fileName: u.fileName, contentType, size: u.blob.size, caption: u.caption, areaId: u.areaId, status: "UPLOADED", createdAt: new Date().toISOString() });
        } catch (e) {
          await update(u, { status: "waiting", error: e instanceof Error ? e.message : String(e) });
        }
      }
    } finally {
      busy.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, userId, inspectionId]);

  const enqueue = useCallback(
    async (files: { blob: Blob; name: string; type: string }[], meta: { caption?: string; areaId?: string | null } = {}) => {
      const rejected: string[] = [];
      for (const f of files) {
        const kind = kindFor(f.type);
        if (!kind) {
          rejected.push(`${f.name}: unsupported file type`);
          continue;
        }
        const item: QueuedUpload = {
          id: crypto.randomUUID(),
          inspectionId,
          userId,
          blob: f.blob,
          fileName: f.name,
          contentType: f.type,
          kind,
          caption: meta.caption ?? "",
          areaId: meta.areaId ?? null,
          status: "queued",
          error: "",
          progress: 0,
          createdAt: Date.now(),
        };
        await putUpload(item);
      }
      await refresh();
      void process();
      return rejected;
    },
    [inspectionId, userId, refresh, process],
  );

  const discard = useCallback(
    async (id: string) => {
      await deleteUpload(id);
      await refresh();
    },
    [refresh],
  );

  useEffect(() => {
    void refresh().then(() => process());
    const onOnline = () => void process();
    window.addEventListener("online", onOnline);
    const t = setInterval(() => void process(), 30_000);
    return () => {
      window.removeEventListener("online", onOnline);
      clearInterval(t);
    };
  }, [refresh, process]);

  return { queue, enqueue, discard, retry: process };
}
