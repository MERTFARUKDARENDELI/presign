import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND } from "@/lib/brand";
import { publishedLegalText } from "@/lib/legal/documents";
import { DATA_ITEM } from "@/lib/navigation";
import { PRIVATE_PATH } from "@/lib/security/csp";

export const metadata: Metadata = {
  title: `${DATA_ITEM.label} · Presign`,
  description: "What Presign reads when it checks a transaction, who else sees it, how long it stays, and what Presign cannot keep private.",
};

/**
 * The one-page answer to "what happens to my data?" for the hosted Presign (audit 2026-12-25, plan 1.8). It is not the
 * legal privacy notice (docs/legal/privacy.md). Every statement is tied to the code that makes it true in
 * tests/security/your-data.test.tsx: change what is collected, sent or kept, and that test names the sentence to change.
 */
const REPO = "https://github.com/MERTFARUKDARENDELI/presign";

const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} rel="noreferrer" className="text-brand-soft underline underline-offset-4">{children}</a>
);

const FLOWS: Array<{ what: string; who: ReactNode; kept: ReactNode }> = [
  {
    what: "The transaction or message you ask us to check",
    who: "Our server, hosted by Vercel. Helius, the blockchain data provider that simulates transactions. An unsent transaction is never handed to Solana's shared public endpoint to simulate, even when Helius is down.",
    kept: "Not stored. We hold it in memory during the check. Afterwards only its hash and our verdict remain, sealed in a token in your browser that expires within 5 minutes.",
  },
  {
    what: "The addresses in it, and the wallets and tokens you look up",
    who: "Vercel and Helius. If Helius is down, we look addresses up at Solana's public endpoint instead. RugCheck gets token addresses. OtterSec gets a program's address when a transaction upgrades that program.",
    kept: "Not stored with your request. Public facts about tokens and programs stay in memory for up to 30 minutes.",
  },
  {
    what: "The site that asked for a signature, and your wallet's name",
    who: "Vercel, when you review a request from a site or from the browser extension.",
    kept: "Not stored. Sealed in a token in your browser that expires within 10 minutes.",
  },
  {
    what: "What you ask the AI to explain",
    who: "Anthropic, and only after you press the button or send a question. An explanation of a signing request sends our findings. The assistant chat sends your question, the transaction or proposal on the page, and our findings. If Anthropic cannot explain a signing request, Google may get the same findings as a backup.",
    kept: "Not stored by us.",
  },
  {
    what: "Your IP address",
    who: "Vercel, and Upstash, which counts requests so that nobody can flood the service. Upstash also marks used approvals, by a random number or a hash, so that none works twice.",
    kept: "The counter expires after a minute. Vercel's own logs last longer (see below).",
  },
  {
    what: "A signed transaction you send through Presign",
    who: "Everyone: sending it publishes it on Solana.",
    kept: "Its signature and result stay in Upstash for 10 minutes, so that a repeated click does not send it twice.",
  },
  {
    what: "Watchtower alerts, if your team uses them",
    who: "Railway hosts it and Telegram delivers it: the chat's id and the multisig addresses it watches.",
    kept: "Until you send /unwatch or /forget in the chat. Backup copies can last longer.",
  },
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-24 space-y-3">
      <h2 id={`${id}-h`} className="text-xl font-semibold text-zinc-100">{title}</h2>
      {children}
    </section>
  );
}

const List = ({ children }: { children: ReactNode }) => <ul className="list-disc space-y-2 pl-5 marker:text-zinc-500">{children}</ul>;

export default function YourDataPage() {
  const notice = publishedLegalText("privacy");
  return (
    <div className="max-w-4xl space-y-10 text-sm leading-6 text-zinc-300">
      <header className="space-y-3">
        <h1 className="text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">{DATA_ITEM.label}</h1>
        <p className="max-w-3xl text-base leading-7 text-zinc-300">
          {BRAND.name} has to read a transaction to tell you what it does. We see it while we check it, and so does the provider that simulates it. We do not store it.
        </p>
        <p className="max-w-3xl text-zinc-400">
          This page covers the {BRAND.name} that we host. If your company runs its own copy, ask the people who run it.
        </p>
      </header>

      <Section id="private" title="What is private and what is already public">
        <List>
          <li>
            <strong className="font-medium text-zinc-100">Already public:</strong> anything on the blockchain. A Squads proposal is there for everyone to read as soon as it is created, and so are a
            wallet&apos;s balances and history. {BRAND.name} cannot hide them.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Private until you act:</strong> a transaction you have not sent, a message you have not signed, and the fact that you are looking at it. An
            unsent transaction can reveal a payment, a deal or a position, so treat it as confidential.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Not needed:</strong> {BRAND.name} reads Solana transactions, messages and proposals. It does not ask for contracts, names, identity documents or
            an account. It never asks for a private key or seed phrase.
          </li>
        </List>
      </Section>

      <Section id="flows" title="Who sees what, and for how long">
        <div role="table" aria-labelledby="flows-h" className="rounded-xl border border-zinc-800">
          <div role="row" className="hidden gap-4 border-b border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-400 md:grid md:grid-cols-[1fr_1.7fr_1.3fr]">
            <span role="columnheader">Data</span>
            <span role="columnheader">Who receives it</span>
            <span role="columnheader">How long we keep it</span>
          </div>
          {FLOWS.map((f) => (
            <div key={f.what} role="row" className="grid gap-2 border-b border-zinc-800 p-4 last:border-b-0 md:grid-cols-[1fr_1.7fr_1.3fr] md:gap-4">
              <span role="rowheader" className="font-medium text-zinc-100">{f.what}</span>
              <span role="cell"><span className="text-xs text-zinc-500 md:sr-only">Who receives it: </span>{f.who}</span>
              <span role="cell"><span className="text-xs text-zinc-500 md:sr-only">How long we keep it: </span>{f.kept}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section id="browser" title="What stays in your browser">
        <List>
          <li>Two cookies, each for 12 hours. One ties a review to your browser session, the other remembers which wallet you proved is yours. Scripts on the page cannot read them.</li>
          <li>Your team policy, if you save one. It is sent with each check that our server runs and not stored there.</li>
          <li>The browser extension&apos;s settings and its last 50 decisions: the site, the type of request and the outcome. A request waiting for your review stays there too, for at most an hour or
            until you close the browser. Removing the extension removes it all.</li>
          <li>No analytics or advertising cookies, and no scripts from other companies.</li>
        </List>
      </Section>

      <Section id="limits" title="What we cannot promise">
        <List>
          <li>
            <strong className="font-medium text-zinc-100">Our providers keep their own records.</strong> Each company named above follows its own terms. Vercel logs the IP address, the time and the web
            address of every request. Our pages keep wallet addresses and unsent transactions out of the part of the web address that is sent.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Our own logs are small, not empty.</strong> They hold the type of check, the risk level, error messages and shortened wallet addresses. We do not
            write the transaction or message to them. Serious errors also go to our team&apos;s alert channel, with keys and tokens removed.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">Only the private check keeps a transaction from us.</strong> On <A href={PRIVATE_PATH}>that page</A> your browser runs the checks and asks the
            blockchain provider you choose, which then sees the transaction. It does fewer checks and does not sign. Every other check on this site sends us the transaction.
          </li>
          <li>
            <strong className="font-medium text-zinc-100">No outside security firm has reviewed {BRAND.name}.</strong> The code is <A href={REPO}>open source</A>, so your own team can.
          </li>
          {notice ? null : (
            <li>
              <strong className="font-medium text-zinc-100">Our legal privacy notice is not published yet.</strong> This page describes how the product works. It is not a contract.
            </li>
          )}
        </List>
      </Section>

      <Section id="companies" title="If your company cannot send transactions out">
        <p>
          Run {BRAND.name} on your own server. Transactions then go to your server and to the blockchain provider you choose, not to us. Without an AI key there are no AI requests. Three settings turn off
          Solana&apos;s public endpoint, RugCheck and OtterSec. A check that is turned off is reported as not done, never as passed. The browser extension needs its own build.{" "}
          <A href={`${REPO}/blob/main/docs/self-host.md`}>How to host it yourself</A>
        </p>
      </Section>

      <Section id="protection" title="How a signing request is protected">
        <List>
          <li>Your wallet signs, not {BRAND.name}. We hold no wallet keys and no funds.</li>
          <li>An approval counts for one request, one wallet and one browser session. It works once and expires within 2 minutes. If the transaction changes after the check, the approval is refused.</li>
          <li>Risk levels come from fixed rules. The AI only explains them and cannot change them.</li>
          <li>
            Found a weakness? <A href={`${REPO}/security/advisories/new`}>Report it privately</A>. Please leave wallet addresses and transactions out of public issues.
          </li>
        </List>
      </Section>

      {notice ? (
        <p>
          The legal version is the <Link href="/privacy" className="text-brand-soft underline underline-offset-4">privacy notice</Link>.
        </p>
      ) : null}
    </div>
  );
}
