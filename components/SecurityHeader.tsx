import Image from "next/image";
import Link from "next/link";
import SystemStatus from "@/components/SystemStatus";
import { SiteNav } from "@/components/layout/SiteNav";
import ConnectWallet from "@/components/wallet/ConnectWallet";
import { BRAND } from "@/lib/brand";

/**
 * Site header: the system status on its own slim row (it can be long, and a cluster mismatch must
 * stay readable on a phone), then the logo, the navigation and the wallet control.
 */
export default function SecurityHeader() {
  return (
    <header className="relative border-b border-zinc-800 pb-4">
      <div className="mb-3 flex min-h-6 justify-start sm:justify-end">
        <SystemStatus />
      </div>
      <div className="flex items-center gap-3 lg:gap-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 rounded-lg focus-visible:outline-2 focus-visible:outline-brand" aria-label={`${BRAND.name} home`}>
          <Image src="/brand/presign-icon.png" alt="" width={40} height={40} priority className="size-9 sm:size-10" />
          {/* Below 360px the mark stands alone (the link is still named): the name would run into the wallet button.
              Not a heading: each page titles itself with its own h1. */}
          <div className="max-[360px]:hidden">
            <p className="text-lg font-bold leading-tight">{BRAND.name}</p>
            <p className="hidden text-xs text-zinc-500 sm:block">{BRAND.tagline}</p>
          </div>
        </Link>
        <SiteNav wallet={<ConnectWallet />} />
      </div>
    </header>
  );
}
