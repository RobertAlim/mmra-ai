import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { assertKeyInPrefix, buildObjectKey, storageEnv, storagePrefix, validateFile } from "../src/lib/storage/r2";

const saved = { R2_ENV: process.env.R2_ENV, VERCEL_ENV: process.env.VERCEL_ENV };
afterEach(() => Object.assign(process.env, saved));

test("prefix is assets/{dev|prod}/mmra/cctv", () => {
  process.env.R2_ENV = "dev";
  assert.equal(storagePrefix(), "assets/dev/mmra/cctv");
  process.env.R2_ENV = "prod";
  assert.equal(storagePrefix(), "assets/prod/mmra/cctv");
});

test("R2_ENV is validated, and defaults by deployment", () => {
  process.env.R2_ENV = "staging";
  assert.throws(() => storageEnv(), /dev" or "prod/);
  process.env.R2_ENV = "";
  process.env.VERCEL_ENV = "production";
  assert.equal(storageEnv(), "prod");
  process.env.VERCEL_ENV = "preview";
  assert.equal(storageEnv(), "dev");
});

test("object keys stay inside the prefix and sanitize file names", () => {
  const key = buildObjectKey(["projects", "PRJ-2026-0001", "inspections", "abc123", "photos"], "Front Gate (1).JPG", "dev");
  assert.match(key, /^assets\/dev\/mmra\/cctv\/projects\/PRJ-2026-0001\/inspections\/abc123\/photos\/[0-9a-f-]{36}-Front-Gate-1-\.JPG$/);
  assert.throws(() => buildObjectKey(["projects", ".."], "x.jpg", "dev"), /Invalid storage path segment/);
  assert.throws(() => buildObjectKey(["a/b"], "x.jpg", "dev"), /Invalid storage path segment/);
  const traversal = buildObjectKey(["projects"], "../../../etc/passwd", "dev");
  assert.ok(traversal.startsWith("assets/dev/mmra/cctv/projects/") && !traversal.includes(".."));
});

test("stored keys outside the prefix are rejected", () => {
  assert.throws(() => assertKeyInPrefix("assets/prod/mmra/cctv/x.jpg", "dev"), /outside/);
  assert.throws(() => assertKeyInPrefix("assets/dev/mmra/cctv/../secret", "dev"), /outside/);
  assert.equal(assertKeyInPrefix("assets/dev/mmra/cctv/projects/a.jpg", "dev"), "assets/dev/mmra/cctv/projects/a.jpg");
});

test("file type and size validation", () => {
  assert.doesNotThrow(() => validateFile("image", "image/jpeg", 1024));
  assert.throws(() => validateFile("image", "application/x-msdownload", 1024), /not allowed/);
  assert.throws(() => validateFile("pdf", "application/pdf", 60 * 1024 * 1024), /too large/);
  assert.throws(() => validateFile("video", "video/mp4", 0), /Empty/);
});
