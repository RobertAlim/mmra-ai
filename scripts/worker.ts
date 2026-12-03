/**
 * Background worker: runs the scheduling engine every minute.
 *   npm run worker
 * Keep it running alongside the web app (e.g. a second terminal, PM2, or a Windows service).
 */
import "dotenv/config";
import { tick } from "../src/lib/scheduler/engine";

const INTERVAL_MS = Number(process.env.WORKER_INTERVAL_MS || 60_000);
let running = false;

async function loop() {
  if (running) return;
  running = true;
  try {
    const result = await tick();
    console.log(new Date().toISOString(), JSON.stringify(result));
  } catch (e) {
    console.error(new Date().toISOString(), "tick failed:", e);
  } finally {
    running = false;
  }
}

console.log(`MMRA AI worker started – ticking every ${INTERVAL_MS / 1000}s`);
void loop();
setInterval(loop, INTERVAL_MS);
