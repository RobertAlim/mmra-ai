import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { errorMessage } from "@/lib/util";

/**
 * Runs a server-action body and redirects back with ?ok= or ?error= so pages can show a flash.
 * (redirect() must be called outside the try/catch – it works by throwing.)
 */
export async function run(back: string, fn: () => Promise<string | void>, successTo?: () => string): Promise<never> {
  let ok: string | void = undefined;
  let error: string | null = null;
  try {
    ok = await fn();
  } catch (e) {
    error = errorMessage(e);
  }
  const base = back.split("?")[0];
  revalidatePath(base);
  if (!error && successTo) redirect(successTo());
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}${error ? `error=${encodeURIComponent(error)}` : `ok=${encodeURIComponent(ok || "Done")}`}`);
}

export const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
export const num = (fd: FormData, k: string) => {
  const v = str(fd, k);
  if (v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
export const bool = (fd: FormData, k: string) => fd.get(k) === "on" || fd.get(k) === "true";
export const backTo = (fd: FormData, fallback: string) => {
  const b = str(fd, "back");
  return b.startsWith("/") ? b.replace(/[?&](ok|error)=[^&]*/g, "") : fallback;
};
