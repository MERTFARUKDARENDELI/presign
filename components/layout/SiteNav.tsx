"use client";

import { ChevronDown, Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WalletNeedTag } from "@/components/layout/WalletNeedTag";
import { DEMO_ITEM, HEADER_LINKS, isCurrent, NAV_GROUPS } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const PANEL_ID = "presign-all-tools";

/**
 * Main navigation. Wide screens get the four starting points as links plus "All tools"; narrow
 * screens get one "Menu" button. Both open the same panel: every feature, grouped by the problem it
 * solves (lib/navigation.ts), so anything is at most two interactions away. A disclosure, not a
 * menu widget: plain links in lists, Escape or a click outside closes it and focus returns to the
 * button that opened it.
 */
export function SiteNav({ wallet }: { wallet: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [openedOn, setOpenedOn] = useState(pathname);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastToggle = useRef<HTMLButtonElement | null>(null);

  // Navigating (back/forward included) closes the panel: adjusted during render, not in an effect.
  if (openedOn !== pathname) {
    setOpenedOn(pathname);
    if (open) setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      lastToggle.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  function toggle(e: React.MouseEvent<HTMLButtonElement>) {
    lastToggle.current = e.currentTarget;
    setOpen((o) => !o);
  }

  return (
    <div ref={rootRef} className="flex min-w-0 flex-1 items-center justify-end gap-2 lg:justify-between">
      <nav aria-label="Main" className="hidden items-center gap-1 text-sm lg:flex">
        {HEADER_LINKS.map((l) => {
          const current = isCurrent(pathname, l.href);
          return (
            <Link
              key={l.href}
              href={l.href}
              aria-current={current ? "page" : undefined}
              className={cn(
                "whitespace-nowrap rounded-lg px-3 py-1.5 text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-white focus-visible:outline-2 focus-visible:outline-brand",
                current && "bg-zinc-900 text-white",
              )}
            >
              {l.label}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={PANEL_ID}
          className={cn(
            "inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-white focus-visible:outline-2 focus-visible:outline-brand",
            open && "bg-zinc-900 text-white",
          )}
        >
          All tools <ChevronDown className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
        </button>
      </nav>

      <div className="flex items-center gap-2">
        {wallet}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={PANEL_ID}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-800 px-2.5 text-sm text-zinc-200 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-brand lg:hidden"
        >
          {open ? <X className="size-4" aria-hidden /> : <Menu className="size-4" aria-hidden />} Menu
        </button>
      </div>

      <div
        id={PANEL_ID}
        hidden={!open}
        className="absolute inset-x-0 top-full z-40 mt-px max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-b-2xl border border-t-0 border-zinc-800 bg-zinc-950 p-4 shadow-2xl shadow-black/60 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-150 sm:p-6"
      >
        <nav aria-label="All tools">
          <ul className="grid gap-x-6 gap-y-7 sm:grid-cols-2 lg:grid-cols-5">
            {NAV_GROUPS.map((g) => (
              <li key={g.id} className="min-w-0">
                <p className="text-sm font-semibold text-zinc-100">{g.title}</p>
                <p className="mt-0.5 text-xs leading-5 text-zinc-500">{g.summary}</p>
                <ul className="mt-3 space-y-1">
                  {g.items.map((item) => (
                    <li key={`${g.id}-${item.label}`}>
                      <Link
                        href={item.href}
                        onClick={() => setOpen(false)}
                        aria-current={pathname === item.href ? "page" : undefined}
                        className="-mx-2 block rounded-lg px-2 py-1.5 hover:bg-zinc-900 focus-visible:outline-2 focus-visible:outline-brand"
                      >
                        <span className="block text-sm text-zinc-200">{item.label}</span>
                        <span className="mt-0.5 flex flex-wrap gap-1.5">
                          {item.wallet && <WalletNeedTag need={item.wallet} />}
                          {item.note && <span className="text-xs text-amber-200/90">{item.note}</span>}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-col gap-2 border-t border-zinc-800 pt-4 text-sm sm:flex-row sm:items-center sm:justify-between">
            <p className="text-zinc-400">
              New here?{" "}
              <Link href={DEMO_ITEM.href} onClick={() => setOpen(false)} className="text-brand-soft underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-brand">
                Take the guided demo
              </Link>{" "}
              with a sample wallet. No wallet needed.
            </p>
            <Link href="/" onClick={() => setOpen(false)} className="text-zinc-500 underline-offset-4 hover:text-zinc-300 hover:underline">
              Back to the overview
            </Link>
          </div>
        </nav>
      </div>
    </div>
  );
}
