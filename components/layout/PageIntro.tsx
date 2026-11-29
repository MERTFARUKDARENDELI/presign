import Link from "next/link";
import type { ReactNode } from "react";
import { WalletNeedTag } from "@/components/layout/WalletNeedTag";
import { NAV_GROUPS, type NavGroup, type WalletNeed } from "@/lib/navigation";

/** Where a page sits in the site: the problem group it belongs to, linked back to the overview. */
export function Breadcrumb({ group }: { group: NavGroup["id"] }) {
  const g = NAV_GROUPS.find((x) => x.id === group);
  if (!g) return null;
  return (
    <nav aria-label="Breadcrumb" className="text-sm text-zinc-500">
      <ol className="flex flex-wrap items-center gap-1.5">
        <li>
          <Link href="/#start" className="underline-offset-4 hover:text-zinc-300 hover:underline">Overview</Link>
        </li>
        <li aria-hidden>/</li>
        <li className="text-zinc-400">{g.title}</li>
      </ol>
    </nav>
  );
}

/**
 * The same opening on every tool page: where you are, what the page does, and what it needs
 * from you (stated in words), so the first screen answers "what do I do here?".
 */
export function PageIntro({ group, title, needs, children }: { group: NavGroup["id"]; title: string; needs?: WalletNeed; children: ReactNode }) {
  return (
    <header className="space-y-2">
      <Breadcrumb group={group} />
      <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
      <div className="max-w-3xl text-sm leading-6 text-zinc-400">{children}</div>
      {needs && <WalletNeedTag need={needs} className="text-xs" />}
    </header>
  );
}
