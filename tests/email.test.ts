/** Brevo email driver: request shape, error surfacing, and SMTP fallback selection. Only the HTTP call is stubbed. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

const realFetch = globalThis.fetch;
let calls: { url: string; init: RequestInit }[] = [];

beforeEach(() => {
  calls = [];
  Object.assign(process.env, { EMAIL_DRIVER: "brevo", BREVO_API_KEY: "xkeysib-test", EMAIL_FROM: "MMRA Admin <mmraitsolutions@gmail.com>" });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stub(status: number, body: unknown) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

test("sends through the Brevo transactional API with sender from EMAIL_FROM", async () => {
  const { sendEmail, transportStatus } = await import("../src/lib/comms/transports");
  assert.equal(transportStatus().EMAIL.configured, true);
  stub(201, { messageId: "<202612031125.123@smtp-relay.mailin.fr>" });
  const id = await sendEmail("Juan Buyer <buyer@acme.ph>", "Quotation Q-2026-0001", "Hello", undefined, { "List-Unsubscribe": "<https://x/u>" });
  assert.equal(id, "<202612031125.123@smtp-relay.mailin.fr>");
  assert.equal(calls[0].url, "https://api.brevo.com/v3/smtp/email");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["api-key"], "xkeysib-test");
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(body.sender, { name: "MMRA Admin", email: "mmraitsolutions@gmail.com" });
  assert.deepEqual(body.to, [{ name: "Juan Buyer", email: "buyer@acme.ph" }]);
  assert.equal(body.subject, "Quotation Q-2026-0001");
  assert.equal(body.textContent, "Hello");
  assert.equal(body.headers["List-Unsubscribe"], "<https://x/u>");
});

test("Brevo errors are reported, never treated as sent", async () => {
  const { sendEmail } = await import("../src/lib/comms/transports");
  stub(401, { code: "unauthorized", message: "Key not found" });
  await assert.rejects(sendEmail("a@b.ph", "s", "t"), /Brevo 401: Key not found/);
});

test("missing API key means email is not configured", async () => {
  const { sendEmail, transportStatus } = await import("../src/lib/comms/transports");
  process.env.BREVO_API_KEY = "";
  assert.equal(transportStatus().EMAIL.configured, false);
  await assert.rejects(sendEmail("a@b.ph", "s", "t"), /not configured/);
});

test("address parsing and driver selection", async () => {
  const { parseAddress, emailDriver } = await import("../src/lib/comms/transports");
  assert.deepEqual(parseAddress("mmraitsolutions@gmail.com"), { email: "mmraitsolutions@gmail.com" });
  assert.deepEqual(parseAddress("'MMRA Admin <mmraitsolutions@gmail.com>'"), { name: "MMRA Admin", email: "mmraitsolutions@gmail.com" });
  assert.equal(parseAddress("not an email"), null);
  process.env.EMAIL_DRIVER = "SMTP";
  assert.equal(emailDriver(), "smtp");
  process.env.EMAIL_DRIVER = "";
  assert.equal(emailDriver(), "brevo");
});
