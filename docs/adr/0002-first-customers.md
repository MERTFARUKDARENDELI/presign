# ADR-002: First customers are Squads multisig teams below STRIDE coverage

- **Status:** Proposed (2026-11-30). Needs both founders' approval.
- **Deciders:** Mert Faruk Darendeli, Tarık Köseler

## Context

- **Census:** 157,117 Squads v4 multisigs on mainnet; 18,939 have ten or more transactions; 98.2% have no time lock.
  13 of 36 widely used programs are upgradeable through a Squads v4 multisig, 8 of them without a time lock
  (`docs/research/multisig-census.json`, 2026-09-27).
- **STRIDE:** the Solana Foundation's program (April 2026) gives protocols above about $10M TVL free monitoring and
  operational security through partners such as Range and Hypernative. Secondary coverage of Breakpoint 2026 puts
  it at about 74% of DeFi TVL.
- **Drift:** the largest Solana loss of 2026 was a signing failure (pre-signed council approvals), not a code bug.
- **No interviews yet:** `docs/hackathon/business.md` records that there have been no customer interviews, so prices
  are hypotheses.

## Decision

1. **Primary customer:** teams whose admin, upgrade or treasury authority sits in a Squads multisig and who are not
   covered by STRIDE. That means protocols below about $10M TVL, DAO treasuries, funds and market makers. The user
   is each signer; the buyer is the security lead, CTO or operations lead.
2. **Secondary channel:** wallets, custodians and AI-agent frameworks through the API/MCP pre-sign gate. This is
   usage-based and comes after the Team product.
3. **Large protocols in STRIDE:** treated as partners, not competitors. Presign adds pre-sign verification, team
   policy and the Guard veto next to their monitoring.
4. **First milestone:** 10 design partners from interviews (`docs/hackathon/customer-discovery.tr.md`), then the
   first 3 paying teams.

## Consequences

- Product work favours what these teams need first: Watchtower for every signer, team policies per organization,
  an audit log of what each signer was shown, Slack/Telegram alerts, and the nonce-migration assistant (SIMD-0723).
- Pricing stays a hypothesis ($99–$499 per multisig per month) until design partners confirm it.

## Revisit

After 10 interviews, or if agent or wallet developers show a stronger buying signal than multisig teams.
