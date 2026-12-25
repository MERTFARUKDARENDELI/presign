---
status: draft
updated: 2026-12-25
title: Privacy and Cookie Policy
---

# Privacy and Cookie Policy

**Draft for legal review (plan A4-04). Not in force.** The facts come from `docs/legal/data-inventory.md`. Items in
[brackets] depend on the company (plan A4-01), the providers' settings and a lawyer's review. For users in Türkiye,
the KVKK notice (`docs/legal/kvkk-aydinlatma.md`) applies as well.

## 1. Controller

[Company name, address, registration number], contact [e-mail address]. [Data protection contact or representative,
if one is required.]

## 2. What we process, and why

- **Wallet addresses and the transactions or messages you ask us to review.** We process them to analyze what a
  request would do. An address and what it did on the blockchain are public. A transaction you have not sent yet, or a
  message, is **not** public: it can show a payment, a deal or a position before anyone else knows of it. To simulate
  it, we send it to our blockchain data provider. We do not store it: analysis runs in memory, and only cryptographic
  hashes are sealed into tokens that expire within minutes.
  Legal basis: performance of the service you request [GDPR Art. 6(1)(b)].
- **Proof that you control a wallet.** Your wallet signs a one-time message that authorizes nothing. We keep the
  verified address in a cookie for 12 hours, so approvals are only made for that wallet. Legal basis: as above.
- **IP addresses.** We use them to limit abuse. One is kept for at most an hour, as part of a rate-limit counter, and
  appears in our hosting provider's logs [retention]. Those logs also hold the web address of each request, which
  names the wallet, token or transaction signature you looked up. Legal basis: our legitimate interest in keeping the service
  available and secure [Art. 6(1)(f)].
- **What you ask an AI model to explain.** Only when you ask: the findings, including text that came from the
  transaction or the site, go to Anthropic, or Google as a backup. [Provider retention and use, per our agreements
  with them.] Legal basis: performance of the service you request.
- **Watchtower (Telegram).** The chat id and the addresses a chat watches, kept until the chat stops watching them or
  sends `/forget`. If you press "Seen" on an alert, your first name appears in that chat; we do not store it.
- **Technical metrics.** Counts and timings by route and outcome, with no identifier of you or your request.

We do not sell data, build advertising profiles or use your data to train models.

## 3. Cookies

Two cookies, both strictly necessary for the security review, and neither used for tracking:

| Cookie | Purpose | Lifetime |
|---|---|---|
| `presign_sid` | Binds your reviews and approvals to this browser session | 12 hours |
| `presign_wallet` | Remembers which wallet you proved you control | 12 hours |

There are no analytics or advertising cookies. If that changes, we will ask for consent first.

## 4. The browser extension

The extension keeps its settings and the last 50 decisions in your browser. When a site asks your wallet to sign, the
extension opens Presign's review page, and that page sends us what is needed for the review: the full transaction or
message, your wallet address, the address of the site that asked, and your wallet's name. We process it as described in
section 2 and do not store it. The extension itself sends us one more thing: the confirmation of an approval you made (a
token, a hash and a random challenge), without cookies. It does not read the pages you visit beyond the signing
requests a site makes to your wallet, and sends nothing about a site that asks for no signature.

## 5. Who receives data

Our processors: hosting (Vercel, Railway), the shared store (Upstash), blockchain data (Helius), AI explanations
(Anthropic, Google), token and program checks (RugCheck, OtterSec), messaging (Telegram, and the Slack/Discord channels
you connect). The full list, with what each one receives, is `docs/legal/data-inventory.md`.

Several are outside the EU and Türkiye. Transfers rely on [standard contractual clauses / adequacy / KVKK transfer
mechanism, to be confirmed with a lawyer].

## 6. How long

As listed above and in the inventory: minutes for review tokens, 12 hours for the session cookies, at most an hour for
rate-limit counters, [log retention] for hosting logs. Watchtower subscriptions are kept until removed. Backups:
[backup retention]. The retention policy is `docs/legal/retention.md`.

## 7. Your rights

You can ask for access, correction, deletion, restriction or portability of your personal data, and object to
processing based on legitimate interest, by writing to [e-mail address]. You can complain to your data protection
authority [the KVKK Board in Türkiye; your EU supervisory authority]. What is already on the blockchain is public, and
we cannot change or remove it.

## 8. Security

Keys and secrets never appear in logs. Tokens are sealed and short-lived, and the service fails closed when it cannot
check something. Our security policy and how to report a vulnerability are in `SECURITY.md`.

## 9. Changes

We will announce material changes here [and how in advance].
