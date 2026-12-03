"use client";
import { Bell, ChevronDown, CircleHelp, LayoutGrid, LogOut, Menu, Search, UserCog } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { logoutAction } from "@/app/actions/auth";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { NavGroup } from "./nav";
import { SidebarBrand, SidebarNav } from "./Sidebar";

export interface HeaderNotification {
  id: string;
  level: string;
  title: string;
  body: string;
  link: string | null;
  ago: string;
}

export function AppHeader({
  user,
  nav,
  notifications,
  unread,
  quickLinks,
}: {
  user: { name: string; roleName: string; canManageUsers: boolean };
  nav: NavGroup[];
  notifications: HeaderNotification[];
  unread: number;
  quickLinks: { href: string; label: string }[];
}) {
  const router = useRouter();
  const searchRef = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const initials = user.name.split(/\s+/).map((s) => s[0]).slice(0, 2).join("").toUpperCase();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <header data-app-header className="sticky top-0 z-30 flex items-center gap-3 bg-transparent px-4 py-4 backdrop-blur-[2px] md:px-8">
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetTrigger asChild>
          <Button variant="secondary" size="icon" className="lg:hidden" aria-label="Open menu">
            <Menu />
          </Button>
        </SheetTrigger>
        <SheetContent className="overflow-y-auto bg-[#121412]">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarBrand />
          <SidebarNav nav={nav} onNavigate={() => setMenuOpen(false)} />
        </SheetContent>
      </Sheet>

      <form
        className="relative ml-auto w-full max-w-md lg:ml-auto"
        onSubmit={(e) => {
          e.preventDefault();
          const q = searchRef.current?.value.trim();
          if (q) router.push(`/search?q=${encodeURIComponent(q)}`);
        }}
      >
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-neutral-500" />
        <input
          ref={searchRef}
          data-slot="input"
          name="q"
          placeholder="Search projects, clients, leads…"
          className="h-11 w-full rounded-2xl border border-neutral-200 bg-white/90 pr-16 pl-10 text-sm shadow-sm outline-none focus:border-lime-500 focus:ring-[3px] focus:ring-lime-300/50"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded-md border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[11px] text-neutral-500 sm:block">Ctrl K</kbd>
      </form>

      <div className="flex items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="relative" aria-label="Notifications">
              <Bell className="size-5" />
              {unread > 0 && <span className="absolute top-1.5 right-1.5 flex min-w-4 items-center justify-center rounded-full bg-lime-500 px-1 text-[10px] font-bold text-neutral-900">{unread > 9 ? "9+" : unread}</span>}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80">
            <DropdownMenuLabel>Notifications</DropdownMenuLabel>
            {notifications.length === 0 && <div className="px-3 py-4 text-sm text-neutral-500">You&apos;re all caught up.</div>}
            {notifications.map((n) => (
              <DropdownMenuItem key={n.id} onSelect={() => n.link && router.push(n.link)} className="flex-col items-start gap-0.5">
                <span className="flex w-full items-center gap-2 font-medium">
                  <span className={`size-2 rounded-full ${n.level === "URGENT" ? "bg-red-500" : n.level === "IMPORTANT" ? "bg-yellow-400" : "bg-lime-500"}`} />
                  <span className="flex-1 truncate">{n.title}</span>
                  <span className="text-[11px] font-normal text-neutral-400">{n.ago}</span>
                </span>
                <span className="line-clamp-2 pl-4 text-xs text-neutral-500">{n.body}</span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => router.push("/notifications")}>View all notifications</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="hidden sm:inline-flex" aria-label="Help">
              <CircleHelp className="size-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Help</DropdownMenuLabel>
            <div className="space-y-1 px-3 py-2 text-xs text-neutral-600">
              <p><b>Ctrl K</b> – search projects, clients and leads</p>
              <p>Official quotations and proposals are released only after owner approval.</p>
              <p>AI estimates are always labelled and never replace technician measurements.</p>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="hidden sm:inline-flex" aria-label="Quick links">
              <LayoutGrid className="size-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Go to</DropdownMenuLabel>
            {quickLinks.map((q) => (
              <DropdownMenuItem key={q.href} onSelect={() => router.push(q.href)}>{q.label}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button data-slot="button" className="ml-1 flex items-center gap-3 rounded-2xl py-1 pr-2 pl-1 text-left outline-none hover:bg-white/70">
              <Avatar className="size-11 ring-2 ring-white">
                <AvatarFallback>{initials || "U"}</AvatarFallback>
              </Avatar>
              <span className="hidden leading-tight md:block">
                <span className="block text-[15px] font-semibold text-neutral-900">{user.name}</span>
                <span className="block text-xs text-neutral-500">{user.roleName}</span>
              </span>
              <ChevronDown className="hidden size-4 text-neutral-500 md:block" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>{user.name}</DropdownMenuLabel>
            {user.canManageUsers && (
              <DropdownMenuItem asChild>
                <Link href="/settings/users" style={{ textDecoration: "none", color: "inherit" }}>
                  <UserCog /> Users & roles
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void logoutAction()}>
              <LogOut /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
