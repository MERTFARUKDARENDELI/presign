import Link from "next/link";
import { BRAND } from "@/lib/brand";
import { publishedLegalLinks } from "@/lib/legal/documents";
import { DATA_ITEM, DEMO_ITEM, NAV_GROUPS } from "@/lib/navigation";

/** Footer: the whole site map by problem (the same list as the menu) and what Presign does and does not do. */
export function SiteFooter() {
  const legal = publishedLegalLinks();
  return (
    <footer className="border-t border-zinc-800 pt-8 text-sm">
      <nav aria-label="Site map" className="grid gap-x-6 gap-y-6 sm:grid-cols-3 lg:grid-cols-6">
        {NAV_GROUPS.map((g) => (
          <div key={g.id} className="min-w-0">
            <p className="font-medium text-zinc-300">{g.title}</p>
            <ul className="mt-2 space-y-1.5">
              {g.items.map((item) => (
                <li key={`${g.id}-${item.label}`}>
                  <Link href={item.href} className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <div className="min-w-0">
          <p className="font-medium text-zinc-300">Start here</p>
          <ul className="mt-2 space-y-1.5">
            <li><Link href="/" className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">Overview</Link></li>
            <li><Link href="/#how-it-works" className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">How it works</Link></li>
            <li><Link href={DEMO_ITEM.href} className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">{DEMO_ITEM.label}</Link></li>
            <li><Link href="/connect" className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">Connect a wallet</Link></li>
            <li><Link href={DATA_ITEM.href} className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">{DATA_ITEM.label}</Link></li>
          </ul>
        </div>
      </nav>
      <p className="mt-8 max-w-4xl text-xs leading-5 text-zinc-500">
        {BRAND.name} is open source (Apache-2.0) and runs on Solana. It never asks for private keys or seed phrases and never signs for you: your wallet does, after you decide. It relays only
        transactions your wallet signed after a {BRAND.name} review (or that it prepared for a cleanup or Guard action). Results are evidence-based signals, not guarantees.
      </p>
      {/* Only published legal texts are linked (plans A4-03, A4-04): a draft has no page. */}
      {legal.length ? (
        <nav aria-label="Legal" className="mt-3 flex flex-wrap gap-x-4 text-xs">
          {legal.map((l) => (
            <Link key={l.href} href={l.href} className="text-zinc-500 underline-offset-4 hover:text-zinc-200 hover:underline">
              {l.label}
            </Link>
          ))}
        </nav>
      ) : null}
    </footer>
  );
}
