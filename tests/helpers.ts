/**
 * Test harness: every test file gets a fresh in-memory PostgreSQL (PGlite) with all migrations applied.
 * External services are never faked inside application code; tests stub only the outbound AI HTTP call
 * and run a minimal local SMTP server so the real email transport is exercised.
 */
import net from "node:net";
import path from "node:path";

process.env.DATABASE_URL = "pglite://memory";
process.env.SESSION_SECRET ||= "test-secret-0123456789abcdef0123456789";
process.env.APP_URL ||= "http://localhost:3000";

export async function setupDb() {
  const { db } = await import("../src/db");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  await migrate(db as never, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  const { syncRbac } = await import("../src/lib/rbac");
  await syncRbac(db);
  return db;
}

export async function makeUser(email: string, roleKeys: string[]) {
  const { db } = await import("../src/db");
  const S = await import("../src/db/schema");
  const { hashPassword } = await import("../src/lib/password");
  const { eq, inArray } = await import("drizzle-orm");
  const [u] = await db.insert(S.users).values({ email, name: email.split("@")[0], passwordHash: hashPassword("correct horse battery") }).returning();
  const roles = await db.select().from(S.roles).where(inArray(S.roles.key, roleKeys));
  await db.insert(S.userRoles).values(roles.map((r) => ({ userId: u.id, roleId: r.id })));
  const { loadAccess } = await import("../src/lib/auth");
  const access = await loadAccess(u.id);
  void eq;
  return { id: u.id, email: u.email, name: u.name, role: access.roles[0], roles: access.roles, permissions: access.permissions, sessionId: "test" };
}

/** Minimal SMTP sink (enough for nodemailer). Returns the port and received messages. */
export function startSmtpSink(): Promise<{ port: number; messages: string[]; close: () => void }> {
  const messages: string[] = [];
  const server = net.createServer((sock) => {
    let data = false;
    let buf = "";
    let msg = "";
    sock.write("220 test ESMTP\r\n");
    sock.on("data", (chunk) => {
      buf += chunk.toString();
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) {
          if (line === ".") {
            data = false;
            messages.push(msg);
            msg = "";
            sock.write("250 OK queued\r\n");
          } else msg += `${line}\n`;
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") sock.write("250-test\r\n250 OK\r\n");
        else if (cmd === "HELO" || cmd === "MAIL" || cmd === "RCPT" || cmd === "RSET" || cmd === "NOOP") sock.write("250 OK\r\n");
        else if (cmd === "DATA") {
          data = true;
          sock.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (cmd === "QUIT") {
          sock.write("221 Bye\r\n");
          sock.end();
        } else sock.write("250 OK\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, messages, close: () => server.close() });
    });
  });
}

/** Replaces only the OpenAI HTTP call with deterministic test replies. */
export function stubOpenAI(reply: (prompt: string) => string) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://api.openai.com")) return real(input as RequestInfo, init);
    const body = JSON.parse(String(init?.body));
    const last = body.messages[body.messages.length - 1].content;
    // Vision calls send content parts; tests see the text parts plus one "[image]" marker per image.
    const prompt: string = Array.isArray(last) ? last.map((p: { type: string; text?: string }) => (p.type === "text" ? p.text : "[image]")).join("\n") : last;
    return new Response(JSON.stringify({ choices: [{ message: { content: reply(prompt) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return () => (globalThis.fetch = real);
}
