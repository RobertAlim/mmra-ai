import { ShieldAlert } from "lucide-react";
import Link from "next/link";

export function AccessDenied() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-2xl border border-neutral-200 bg-white p-8 text-center shadow-sm">
      <ShieldAlert className="mx-auto mb-3 size-10 text-lime-600" />
      <h1 className="text-xl">You don&apos;t have access to this page</h1>
      <p className="text-neutral-500">Your role doesn&apos;t include this module. Ask the owner if you need access.</p>
      <Link href="/" className="mt-3 inline-block font-semibold">Back to dashboard</Link>
    </div>
  );
}
