"use client";
import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { NAV_ICONS } from "./icons";
import type { NavGroup } from "./nav";

function isActive(pathname: string, href: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function SidebarNav({ nav, onNavigate }: { nav: NavGroup[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const activeGroup = nav.find((g) => (g.href ? isActive(pathname, g.href) : g.links?.some((l) => isActive(pathname, l.href))))?.key;
  const [open, setOpen] = useState<string | null>(activeGroup ?? null);

  return (
    <nav className="flex flex-col gap-1 px-3">
      {nav.map((g) => {
        const Icon = NAV_ICONS[g.icon];
        const active = g.key === activeGroup;
        const base = cn(
          "group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] font-medium transition-colors",
          active ? "bg-gradient-to-r from-lime-300 to-lime-500 text-neutral-900 shadow-[0_6px_20px_-8px_rgba(163,230,53,0.8)]" : "text-neutral-200 hover:bg-white/5 hover:text-white",
        );
        if (g.href)
          return (
            <Link key={g.key} href={g.href} onClick={onNavigate} className={cn(base, "hover:no-underline")} style={{ textDecoration: "none" }}>
              <Icon className="size-5" />
              <span>{g.label}</span>
            </Link>
          );
        return (
          <Collapsible.Root key={g.key} open={open === g.key} onOpenChange={(o) => setOpen(o ? g.key : null)}>
            <Collapsible.Trigger data-slot="button" className={base}>
              <Icon className="size-5" />
              <span className="flex-1 text-left">{g.label}</span>
              <ChevronDown className={cn("size-4 transition-transform", open === g.key && "rotate-180")} />
            </Collapsible.Trigger>
            <Collapsible.Content className="mt-1 mb-1 ml-5 flex flex-col border-l border-white/10 pl-3">
              {g.links!.map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  onClick={onNavigate}
                  style={{ textDecoration: "none" }}
                  className={cn(
                    "flex items-center justify-between rounded-lg px-3 py-1.5 text-sm",
                    isActive(pathname, l.href) ? "bg-white/10 font-semibold text-lime-300" : "text-neutral-400 hover:bg-white/5 hover:text-white",
                  )}
                >
                  {l.label}
                  {l.phase && <span className="rounded-full bg-white/10 px-1.5 text-[10px] text-neutral-400">P{l.phase}</span>}
                </Link>
              ))}
            </Collapsible.Content>
          </Collapsible.Root>
        );
      })}
    </nav>
  );
}

export function SidebarBrand() {
  return (
    <Link href="/" className="block px-6 pt-6 pb-5" aria-label="MMRA IT Solutions – dashboard">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/mmra-logo.svg" alt="MMRA IT Solutions" className="h-14 w-auto" />
    </Link>
  );
}

export function SidebarFooter() {
  return (
    <div className="relative mt-6 overflow-hidden">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/sidebar-cctv.jpg" alt="CCTV Solutions – Design. Install. Secure." className="w-full select-none" />
    </div>
  );
}
