/**
 * Device storage for offline inspection work (IndexedDB).
 *  - docs:     latest local copy of each inspection document + the server version it is based on
 *  - uploads:  files captured on the device and waiting to be uploaded
 * Entries are keyed per signed-in user. Nothing here is deleted until the server has confirmed it.
 */
import type { InspectionDocument } from "@/lib/inspections/model";

const DB_NAME = "mmra-inspections";
const DB_VERSION = 1;

export interface LocalDoc {
  key: string;
  inspectionId: string;
  userId: string;
  document: InspectionDocument;
  baseVersion: number;
  dirty: boolean;
  updatedAt: number;
}

export interface QueuedUpload {
  id: string;
  inspectionId: string;
  userId: string;
  blob: Blob;
  fileName: string;
  contentType: string;
  kind: "image" | "video" | "pdf" | "audio";
  caption: string;
  areaId: string | null;
  status: "queued" | "uploading" | "waiting" | "failed";
  error: string;
  progress: number;
  createdAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function idbAvailable() {
  return typeof indexedDB !== "undefined";
}

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("docs")) db.createObjectStore("docs", { keyPath: "key" });
        if (!db.objectStoreNames.contains("uploads")) {
          const s = db.createObjectStore("uploads", { keyPath: "id" });
          s.createIndex("byInspection", ["userId", "inspectionId"]);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req ? (req.result as T) : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export const docKey = (userId: string, inspectionId: string) => `${userId}:${inspectionId}`;

export async function getLocalDoc(userId: string, inspectionId: string) {
  if (!idbAvailable()) return undefined;
  return tx<LocalDoc>("docs", "readonly", (s) => s.get(docKey(userId, inspectionId)) as IDBRequest<LocalDoc>);
}

export async function putLocalDoc(entry: Omit<LocalDoc, "key" | "updatedAt">) {
  if (!idbAvailable()) return;
  await tx("docs", "readwrite", (s) => s.put({ ...entry, key: docKey(entry.userId, entry.inspectionId), updatedAt: Date.now() }));
}

export async function listUploads(userId: string, inspectionId: string) {
  if (!idbAvailable()) return [] as QueuedUpload[];
  return (await tx<QueuedUpload[]>("uploads", "readonly", (s) => s.index("byInspection").getAll([userId, inspectionId]) as IDBRequest<QueuedUpload[]>)) ?? [];
}

export async function putUpload(u: QueuedUpload) {
  await tx("uploads", "readwrite", (s) => s.put(u));
}

export async function deleteUpload(id: string) {
  await tx("uploads", "readwrite", (s) => s.delete(id));
}

/** Ask the browser not to evict our storage under pressure (best effort). */
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* not supported */
  }
}

export function downloadJson(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
