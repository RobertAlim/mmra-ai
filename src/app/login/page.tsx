import { loginAction } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClearOfflinePages } from "@/components/inspections/ClearOfflinePages";

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <ClearOfflinePages />
      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#121412] bg-[radial-gradient(600px_400px_at_10%_0%,rgba(132,204,22,0.25),transparent)] p-10 text-white lg:flex">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/mmra-logo.svg" alt="MMRA IT Solutions" className="h-14 w-auto self-start" />
        <div>
          <h1 className="text-4xl font-extrabold text-white">CCTV Project Operations</h1>
          <p className="mt-2 max-w-md text-neutral-300">From client requirements and site inspections to validated designs, quotations and proposals – with the owner in control of every commitment.</p>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/sidebar-cctv.jpg" alt="" aria-hidden className="w-72 self-end rounded-2xl opacity-90" />
      </div>
      <div className="mmra-bg flex items-center justify-center p-6">
        <form action={loginAction} className="w-full max-w-sm rounded-3xl border border-neutral-200 bg-white p-8 shadow-xl">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/mmra-logo-dark.svg" alt="MMRA IT Solutions" className="mb-6 h-11 w-auto lg:hidden" />
          <h2 className="text-2xl font-bold">Sign in</h2>
          <p className="mb-5 text-sm text-neutral-500">Use your MMRA account</p>
          {sp.error && <div className="mb-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{sp.error}</div>}
          <label data-slot="label" className="mb-1 block text-xs font-semibold text-neutral-600" htmlFor="email">Email</label>
          <Input id="email" name="email" type="email" autoComplete="username" required autoFocus className="mb-3" />
          <label data-slot="label" className="mb-1 block text-xs font-semibold text-neutral-600" htmlFor="password">Password</label>
          <Input id="password" name="password" type="password" autoComplete="current-password" required className="mb-5" />
          <Button type="submit" className="w-full" size="lg">Sign in</Button>
        </form>
      </div>
    </div>
  );
}
