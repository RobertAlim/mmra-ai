/**
 * Cloudflare R2 file storage (S3-compatible API).
 *
 * Every object lives under the fixed prefix   assets/{dev|prod}/mmra/cctv
 * (already created in Cloudflare). R2_ENV selects dev or prod.
 *
 * Object keys are built only by buildObjectKey() – callers never pass raw keys – so files can never be
 * written outside the prefix. Large files (photos, videos, PDFs, voice notes) go to R2; their key and
 * metadata are stored in PostgreSQL (Phase 3 inspection_attachments).
 */
import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export type StorageEnv = "dev" | "prod";

export function storageEnv(): StorageEnv {
  const v = (process.env.R2_ENV ?? "").trim().toLowerCase();
  if (v === "dev" || v === "prod") return v;
  if (v) throw new Error(`R2_ENV must be "dev" or "prod" (got "${process.env.R2_ENV}")`);
  // Not set: production deployments use prod, everything else dev.
  return process.env.VERCEL_ENV === "production" ? "prod" : "dev";
}

/** Root path for all MMRA CCTV files: assets/{dev|prod}/mmra/cctv */
export function storagePrefix(env: StorageEnv = storageEnv()) {
  return `assets/${env}/mmra/cctv`;
}

export function r2Configured() {
  return !!(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET);
}

let client: S3Client | null = null;
function r2() {
  if (!r2Configured()) throw new Error("Cloudflare R2 is not configured (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET)");
  if (!client) {
    client = new S3Client({
      region: "auto",
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
    });
  }
  return client;
}
const bucket = () => process.env.R2_BUCKET!;

// ── File type & size rules ──
export const FILE_RULES = {
  image: { mime: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"], maxBytes: 25 * 1024 * 1024 },
  video: { mime: ["video/mp4", "video/quicktime", "video/webm"], maxBytes: 500 * 1024 * 1024 },
  pdf: { mime: ["application/pdf"], maxBytes: 50 * 1024 * 1024 },
  audio: { mime: ["audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg", "audio/wav", "audio/x-m4a"], maxBytes: 50 * 1024 * 1024 },
  document: { mime: ["application/pdf", "image/png", "image/jpeg"], maxBytes: 50 * 1024 * 1024 },
} as const;
export type FileKind = keyof typeof FILE_RULES;

export function validateFile(kind: FileKind, contentType: string, size: number) {
  const rule = FILE_RULES[kind];
  if (!(rule.mime as readonly string[]).includes(contentType)) throw new Error(`File type ${contentType || "unknown"} is not allowed for ${kind}`);
  if (!Number.isFinite(size) || size <= 0) throw new Error("Empty file");
  if (size > rule.maxBytes) throw new Error(`File is too large (max ${Math.round(rule.maxBytes / 1024 / 1024)} MB for ${kind})`);
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function safeFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^[-.]+/, "").slice(-80);
  return cleaned || "file";
}

/**
 * Builds an object key under the MMRA prefix, e.g.
 *   assets/dev/mmra/cctv/projects/PRJ-2026-0001/inspections/<id>/photos/<uuid>-front-gate.jpg
 * Segments are validated so a key can never escape the prefix.
 */
export function buildObjectKey(segments: string[], fileName: string, env: StorageEnv = storageEnv()) {
  for (const s of segments) if (!SAFE_SEGMENT.test(s)) throw new Error(`Invalid storage path segment: ${s}`);
  return `${storagePrefix(env)}/${segments.join("/")}/${randomUUID()}-${safeFileName(fileName)}`;
}

/** Throws unless the key is inside the configured prefix (defense in depth for stored keys). */
export function assertKeyInPrefix(key: string, env: StorageEnv = storageEnv()) {
  const prefix = `${storagePrefix(env)}/`;
  if (!key.startsWith(prefix) || key.includes("..") || key.includes("//")) throw new Error("Storage key is outside the MMRA CCTV path");
  return key;
}

export async function putObject(key: string, body: Uint8Array | Buffer, contentType: string, metadata?: Record<string, string>) {
  assertKeyInPrefix(key);
  await r2().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType, Metadata: metadata }));
  return key;
}

/** Short-lived URL a browser can PUT a file to directly (keeps large uploads off the server). */
export async function presignedUploadUrl(key: string, contentType: string, expiresInSec = 600) {
  assertKeyInPrefix(key);
  return getSignedUrl(r2(), new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: contentType }), { expiresIn: expiresInSec });
}

/** Short-lived download/view URL – the bucket itself stays private. */
export async function presignedDownloadUrl(key: string, expiresInSec = 300, downloadName?: string) {
  assertKeyInPrefix(key);
  return getSignedUrl(
    r2(),
    new GetObjectCommand({ Bucket: bucket(), Key: key, ...(downloadName ? { ResponseContentDisposition: `attachment; filename="${safeFileName(downloadName)}"` } : {}) }),
    { expiresIn: expiresInSec },
  );
}

export async function objectInfo(key: string) {
  assertKeyInPrefix(key);
  const head = await r2().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
  return { size: head.ContentLength ?? 0, contentType: head.ContentType ?? "", etag: head.ETag ?? "" };
}

export async function deleteObject(key: string) {
  assertKeyInPrefix(key);
  await r2().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
}
