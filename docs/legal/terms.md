---
status: draft
updated: 2026-12-02
title: Terms of Use
---

# Terms of Use

**Draft for legal review (plan A4-03). Not in force.** Items in [brackets] depend on the company (plan A4-01) and a
lawyer's review.

## 1. Who we are

Presign is provided by [company name, registered address, registration number] ("Presign", "we"). Contact:
[e-mail address].

## 2. What Presign does

Presign analyzes Solana transactions, messages and multisig proposals before they are signed. It decodes what a
request would do, simulates it where it can, applies deterministic rules and shows you the evidence. An AI model can
explain those findings when you ask. It never decides the verdict.

**Presign advises. You decide.** Presign may recommend that you do not sign; the decision, and the signature, are
yours, made in your own wallet.

## 3. What Presign does not do

- Presign never asks for your seed phrase, private key or wallet password, and never holds funds or keys for you.
- Presign does not sign for your wallet. It relays a transaction to the network only when you ask it to, after your
  own wallet signed it.
- Presign does not give financial, investment, legal or tax advice.

## 4. Results are evidence, not a guarantee

A result reflects the data Presign could read when it ran. It can be incomplete or wrong: data sources fail, programs
and on-chain state change after a review, and new attack techniques appear. "No risk found" means the completed checks
raised no signal. It is not a promise that signing is safe. When Presign could not complete a check, it says so and
never reports the request as safe. You remain responsible for what you sign.

## 5. The browser extension

The extension holds a signing request a site sends to your wallet until you have seen Presign's review, then forwards
exactly the reviewed bytes, or nothing. It cannot control your wallet's own code. Your wallet's confirmation window
stays the final check.

## 6. Acceptable use

Do not:
- overload the service, get around rate limits, or use automated means beyond the API's limits;
- probe or attack the service or other users, except through our security policy (`SECURITY.md`);
- use Presign to help defraud anyone.

We may limit or block access that does.

## 7. The API

- The versioned API (`/api/v1`, documented at `/openapi.json`) follows the versioning policy in `docs/api/versioning.md`.
- An automated system must treat any gate other than `no_known_risk` as "do not sign without a person". It must
  treat an error as a refusal.
- Rate limits apply. API keys and plans, when offered (plan A3-07), come with their own terms: [usage limits, fees].
- Results may be shown to your own users with attribution to Presign. Do not present them as a guarantee.

## 8. Open source

Presign's source code is published under the Apache License 2.0. That license governs the code; these terms govern
the hosted service.

## 9. Availability and changes

The service is provided as it is and as available. It can change, pause or stop. We announce material changes to these
terms [how and how far in advance].

## 10. Liability

[Limitation of liability, exclusions, and their limits under mandatory consumer law: to be drafted by a lawyer for the
company's jurisdiction and the users' jurisdictions (Türkiye, the EU).]

## 11. Law and disputes

[Governing law and competent courts, consumer exceptions: to be set with the company (plan A4-01).]
