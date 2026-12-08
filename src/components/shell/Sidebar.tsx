"use client";
import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { BrandLogo } from "./BrandLogo";
import { NAV_ICONS } from "./icons";
import { resolveActive, type NavGroup } from "./nav";

export function SidebarNav({ nav, onNavigate }: { nav: NavGroup[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const [preferGroup, setPreferGroup] = useState<string | null>(null);
  const active = resolveActive(nav, pathname, preferGroup);
  const activeGroup = active?.group ?? null;
  const [open, setOpen] = useState<string | null>(activeGroup);

  // Keep the expanded group in step with the route (refresh, direct URL, back/forward).
  useEffect(() => {
    if (activeGroup && nav.find((g) => g.key === activeGroup)?.links) setOpen(activeGroup);
  }, [activeGroup, nav]);

  const go = (groupKey: string) => {
    setPreferGroup(groupKey);
    onNavigate?.();
  };

  return (
    <nav className="flex flex-col gap-1 px-3" aria-label="Main">
      {nav.map((g) => {
        const Icon = NAV_ICONS[g.icon];
        const isGroupActive = g.key === activeGroup;
        if (g.href) {
          const selected = isGroupActive && active?.href === g.href;
          return (
            <Link
              key={g.key}
              href={g.href}
              onClick={() => go(g.key)}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] font-medium transition-colors hover:no-underline",
                selected ? "bg-gradient-to-r from-lime-300 to-lime-500 text-neutral-900 shadow-[0_6px_20px_-8px_rgba(163,230,53,0.8)]" : "text-neutral-200 hover:bg-white/5 hover:text-white",
              )}
              style={{ textDecoration: "none" }}
            >
              <Icon className="size-5" />
              <span>{g.label}</span>
            </Link>
          );
        }
        // A group is never "selected" itself – it only shows that the selected page is inside it.
        return (
          <Collapsible.Root key={g.key} open={open === g.key} onOpenChange={(o) => setOpen(o ? g.key : null)}>
            <Collapsible.Trigger
              data-slot="button"
              className={cn(
                "group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] font-medium transition-colors",
                isGroupActive ? "bg-white/[0.06] text-white" : "text-neutral-200 hover:bg-white/5 hover:text-white",
              )}
            >
              <Icon className={cn("size-5", isGroupActive && "text-lime-400")} />
              <span className="flex-1 text-left">{g.label}</span>
              <ChevronDown className={cn("size-4 transition-transform", open === g.key && "rotate-180")} />
            </Collapsible.Trigger>
            <Collapsible.Content className="mt-1 mb-1 ml-5 flex flex-col border-l border-white/10 pl-3">
              {g.links!.map((l) => {
                const selected = isGroupActive && active?.href === l.href;
                return (
                  <Link
                    key={l.href}
                    href={l.href}
                    onClick={() => go(g.key)}
                    aria-current={selected ? "page" : undefined}
                    style={{ textDecoration: "none" }}
                    className={cn(
                      "flex items-center justify-between rounded-lg px-3 py-1.5 text-sm transition-colors",
                      selected ? "bg-gradient-to-r from-lime-300 to-lime-500 font-semibold text-neutral-900" : "text-neutral-400 hover:bg-white/5 hover:text-white",
                    )}
                  >
                    {l.label}
                    {l.phase && <span className="rounded-full bg-white/10 px-1.5 text-[10px] text-neutral-400">P{l.phase}</span>}
                  </Link>
                );
              })}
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
      <BrandLogo height={56} />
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
