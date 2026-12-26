import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { connection } from "next/server";
import SecurityHeader from "@/components/SecurityHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import WalletProviders from "@/components/providers/WalletProviders";
import { BRAND } from "@/lib/brand";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const TITLE = `${BRAND.name} — ${BRAND.tagline}`;

// Icons and share images come from the file conventions in app/ (icon.png, apple-icon.png,
// favicon.ico, opengraph-image.png, twitter-image.png). Their absolute URLs use PRESIGN_CANONICAL_ORIGIN when set,
// else the Vercel project's production domain; without either (self-hosted), Next.js would use localhost (MAINT-001).
function metadataBase(): URL | undefined {
  for (const candidate of [process.env.PRESIGN_CANONICAL_ORIGIN, process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`]) {
    if (!candidate) continue;
    try {
      return new URL(candidate);
    } catch {
      // not a URL: try the next one
    }
  }
  return undefined;
}

export const metadata: Metadata = {
  metadataBase: metadataBase(),
  title: TITLE,
  description: BRAND.description,
  applicationName: BRAND.name,
  openGraph: { title: TITLE, description: BRAND.description, siteName: BRAND.name, type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: BRAND.description },
  // See translate="no" below.
  other: { google: "notranslate" },
};

export const viewport: Viewport = {
  themeColor: "#09090b",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Render per request: the CSP nonce from proxy.ts exists only at request time (a static page has no nonce).
  await connection();
  return (
    // Browser translation rewrites the text nodes React owns: reviews then stop updating (a clicked scenario
    // showed nothing in a translated Chrome), and a machine translation could change what a warning says.
    <html
      lang="en"
      translate="no"
      // In-page anchors scroll smoothly (globals.css); route changes jump, as before (Next.js 16 opt-in).
      data-scroll-behavior="smooth"
      className={`notranslate dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-zinc-950 text-zinc-100">
        <WalletProviders>
          <a href="#main" className="sr-only z-50 rounded-lg bg-brand px-4 py-2 font-semibold text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4">
            Skip to content
          </a>
          <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-4 py-6 sm:px-6">
            <SecurityHeader />
            {/* At least a screen tall: the footer starts below the fold, so it cannot jump while a page loads its data. */}
            <main id="main" tabIndex={-1} className="flex min-h-svh flex-1 flex-col py-6 outline-none">{children}</main>
            <SiteFooter />
          </div>
        </WalletProviders>
      </body>
    </html>
  );
}
