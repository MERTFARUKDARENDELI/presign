import type { Metadata } from "next";
import { ExternalLink } from "lucide-react";
import { Breadcrumb } from "@/components/layout/PageIntro";
import { Address } from "@/components/security/badges";
import { DRIFT_EXPLOIT_TXS, DRIFT_MULTISIG, DRIFT_NEW_ADMIN, DRIFT_NONCE_ACCOUNTS } from "@/lib/demo/drift";
import { DriftReplay } from "./DriftReplay";

const TITLE = "The Drift exploit, replayed · Presign";
const DESCRIPTION = "The exact transactions two Drift Security Council members pre-signed, run through Presign. No wallet needed.";

// Page-level share card: without it, links to this page show the home page's title and description.
// A page's openGraph / twitter replace the layout's, image included, so the root share images are named again.
const SHARE_IMAGE = { width: 1200, height: 630, alt: "Presign — Know exactly what you sign." };
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, siteName: "Presign", type: "article", images: [{ url: "/opengraph-image.png", ...SHARE_IMAGE }] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [{ url: "/twitter-image.png", ...SHARE_IMAGE }] },
};

const utc = (s: number) => new Date(s * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";

const SOURCES = [
  { label: "The Block — Drift links the exploit to a six-month social-engineering operation", href: "https://www.theblock.co/news/ecosystems/2026-04-05-drift-links-280-million-exploit-to-six-month-social-engineering-op-run-by-suspected-north-korean-actors-396361" },
  { label: "Chainalysis — lessons from the Drift hack", href: "https://www.chainalysis.com/blog/lessons-from-the-drift-hack/" },
  { label: "BlockSec — multisig governance compromise via durable nonce", href: "https://blocksec.com/blog/drift-protocol-incident-multisig-governance-compromise-via-durable-nonce-exploitation" },
  { label: "CoinDesk — Drift's recovery plan ($295.4M)", href: "https://www.coindesk.com/business/2026/05/05/drift-outlines-a-recovery-plan-for-users-after-usd295-million-dprk-linked-exploit" },
  { label: "TRM Labs — Drift Protocol heist", href: "https://www.trmlabs.com/resources/blog/north-korean-hackers-attack-drift-protocol-in-285-million-heist" },
];

export default function DriftCasePage() {
  const [t1, t2] = DRIFT_EXPLOIT_TXS;
  const [n1, n2] = DRIFT_NONCE_ACCOUNTS;
  const gap = t2.blockTime - t1.blockTime;
  const days = (from: number, to: number) => Math.floor((to - from) / 86_400);
  return (
    <div className="space-y-10">
      <header className="max-w-3xl">
        <div className="mb-3"><Breadcrumb group="multisig" /></div>
        <p className="text-sm font-semibold uppercase tracking-wider text-red-300">Case study · April 1, 2026</p>
        <h2 className="mt-2 text-3xl font-bold sm:text-4xl">The Drift exploit, replayed</h2>
        <p className="mt-4 text-zinc-400">
          About $285M was drained from the users of Drift Protocol, Solana&apos;s largest perpetuals exchange (Drift later put the loss at $295M). There was no contract bug and no
          private key was stolen. After a six-month social-engineering operation that, according to Drift, likely compromised two contributors&apos; devices, two of the five Security Council members
          pre-signed transactions they did not fully understand. The transactions used durable nonces, so they never expired, and the multisig&apos;s time lock had been removed days
          earlier. The proposal that handed over Drift&apos;s admin appeared on chain and executed {gap} second{gap === 1 ? "" : "s"} apart. Below are those exact transactions.
        </p>
      </header>

      <section aria-labelledby="timeline">
        <h3 id="timeline" className="mb-4 text-sm font-semibold uppercase tracking-wider text-zinc-500">Timeline</h3>
        <ol className="relative space-y-5 border-l border-zinc-800 pl-6">
          <li>
            <p className="text-sm text-zinc-500">Fall 2025 – March 2026 (per Drift)</p>
            <p className="text-zinc-200">
              Attackers posing as a trading firm build trust with Drift contributors in person. Drift says two contributors&apos; devices were likely compromised: one through a shared
              code repository, one through a beta &quot;wallet&quot; app.
            </p>
          </li>
          <li>
            <p className="text-sm text-zinc-500">{utc(n1.blockTime)} · slot {n1.slot.toLocaleString("en-US")} · on chain</p>
            <p className="text-zinc-200">
              An address that is not a council member, <Address value={n1.createdBy} n={6} />, creates durable nonce account <Address value={n1.account} n={6} /> and names member{" "}
              <Address value={n1.authority} n={6} /> as its authority. That needs no signature from the member. The account is not used again until the attack, so the member&apos;s
              signature on the attack transaction was made after this moment.
            </p>
            <a href={`https://explorer.solana.com/tx/${n1.signature}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200">View on explorer <ExternalLink className="size-3" aria-hidden /></a>
          </li>
          <li>
            <p className="text-sm text-zinc-500">March 26, 2026 (per Chainalysis)</p>
            <p className="text-zinc-200">The Security Council migrates to a 2-of-5 multisig with zero time lock.</p>
          </li>
          <li>
            <p className="text-sm text-zinc-500">{utc(n2.blockTime)} · slot {n2.slot.toLocaleString("en-US")} · on chain</p>
            <p className="text-zinc-200">
              The same address creates a second nonce account, <Address value={n2.account} n={6} />, for member <Address value={n2.authority} n={6} />. It too stays unused until the attack.
            </p>
            <a href={`https://explorer.solana.com/tx/${n2.signature}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200">View on explorer <ExternalLink className="size-3" aria-hidden /></a>
          </li>
          <li>
            <p className="text-sm text-zinc-500">Late March (per incident reports)</p>
            <p className="text-zinc-200">The two members sign transactions that use these nonces — blind signing. The signatures stay valid indefinitely and are not on chain until used.</p>
          </li>
          <li>
            <p className="text-sm text-zinc-500">{utc(t1.blockTime)} · slot {t1.slot.toLocaleString("en-US")}</p>
            <p className="text-zinc-200">Member <Address value={t1.signer} n={6} />&apos;s pre-signed transaction lands: advance nonce → create proposal #7 → approve it.</p>
            <a href={`https://explorer.solana.com/tx/${t1.signature}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200">View on explorer <ExternalLink className="size-3" aria-hidden /></a>
          </li>
          <li>
            <p className="text-sm text-zinc-500">{utc(t2.blockTime)} · slot {t2.slot.toLocaleString("en-US")}</p>
            <p className="text-zinc-200">
              Member <Address value={t2.signer} n={6} />&apos;s pre-signed transaction lands: advance nonce → approve → execute. The vault calls Drift&apos;s <span className="font-mono">updateAdmin</span>: the
              new admin is <Address value={DRIFT_NEW_ADMIN} n={6} />, an address outside the multisig.
            </p>
            <a href={`https://explorer.solana.com/tx/${t2.signature}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-200">View on explorer <ExternalLink className="size-3" aria-hidden /></a>
          </li>
          <li>
            <p className="text-sm text-zinc-500">Right after (per incident reports)</p>
            <p className="text-zinc-200">
              With admin control, the attacker lists a worthless token as collateral and withdraws users&apos; real assets — the largest withdrawals within minutes. The multisig did
              not hold those funds; it held the admin role that let the attacker take them.
            </p>
          </li>
        </ol>
      </section>

      <section aria-labelledby="lesson" className="max-w-3xl space-y-2 text-sm text-zinc-400">
        <h3 id="lesson" className="text-sm font-semibold uppercase tracking-wider text-zinc-500">What was missing</h3>
        <p>
          A screen that says what a signature does, and a hand that can still say &quot;stop&quot;. The signers&apos; devices were compromised, so a warning on that same screen could
          have been faked too. That is why {"Presign"} sends the same brief to every signer&apos;s phone through Watchtower, shows the message hash to compare on a hardware wallet,
          and why <a href="/docs#presign-guard" className="text-fuchsia-300 underline-offset-4 hover:underline">Presign Guard</a> makes critical actions wait for a veto by any
          one guardian. We cannot say Presign would have stopped this attack; we can show what these bytes do.
        </p>
        <p>
          The trail was also public before the attack: the nonce accounts naming two council members as their authority were on chain {days(n1.blockTime, t1.blockTime)} days and{" "}
          {days(n2.blockTime, t2.blockTime)} day{days(n2.blockTime, t2.blockTime) === 1 ? "" : "s"} earlier, created by an address outside the council. Presign now flags any vote
          that lands through a durable nonce, or through the programs replacing them (inspect <a href={`/verify?q=${DRIFT_MULTISIG}%20%237`} className="text-fuchsia-300 underline-offset-4 hover:underline">proposal #7</a>).
          Watching for new nonce accounts that name a member is on our roadmap: it needs a full transaction stream, because about 240 transactions per second touch durable nonces on mainnet.
        </p>
      </section>

      <section aria-labelledby="replay">
        <h3 id="replay" className="mb-2 text-sm font-semibold uppercase tracking-wider text-zinc-500">Run Presign on what they signed</h3>
        <p className="mb-4 max-w-3xl text-sm text-zinc-400">
          Each button sends the exact message bytes that member signed (signatures removed) to the same analysis any signer would use. The multisig <Address value={DRIFT_MULTISIG} n={6} /> and Drift&apos;s
          IDL are read live from mainnet. The simulation fails today because those accounts have since changed — the verdict comes from the bytes themselves.
        </p>
        <DriftReplay />
      </section>

      <section aria-labelledby="sources" className="text-sm">
        <h3 id="sources" className="mb-2 text-sm font-semibold uppercase tracking-wider text-zinc-500">Sources</h3>
        <ul className="space-y-1">
          {SOURCES.map((s) => (
            <li key={s.href}><a href={s.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200">{s.label} <ExternalLink className="size-3" aria-hidden /></a></li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-zinc-600">Transaction data is public mainnet data. Off-chain details (how signatures were obtained, the drain) are summarized from the reports above.</p>
      </section>
    </div>
  );
}
