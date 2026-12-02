# ADR-001: Solana first; other chains only on demand

- **Status:** Proposed (2026-11-30). Needs both founders' approval.
- **Deciders:** Mert Faruk Darendeli, Tarık Köseler

## Context

Research notes from November 2026 proposed separate analysis engines for EVM, Bitcoin, Cosmos, Polkadot, TON,
XRP Ledger and Move chains, bridges, exchange wallet fleets and MPC/TSS monitoring. Each of these is a product of its
own, and the team is two people.

Presign's evidence-backed strengths are Solana-specific: Squads v4 decoding (36 instructions, embedded vault payloads),
durable-nonce and offline-signer detection, Anchor IDL decoding from chain, the Guard program, team policies and the
mainnet census (157,117 Squads v4 multisigs, 98.2% without a time lock; 18,939 with ten or more transactions).

The large multi-chain players (Blockaid, Hypernative, Hexagate) are strongest exactly where those engines would
compete.

## Decision

1. Presign stays Solana-first. Depth on Solana multisigs, governance and signing comes before breadth.
2. Every non-Solana engine stays in plan stage A22 ("conditional"). One starts only when:
   - the Team product is live with at least 3 paying customers;
   - an independent Guard audit has started;
   - at least 3 customers ask for that chain.
3. If EVM starts, it starts as a signature analyzer only (EIP-7702 authorizations, Permit/Permit2, EIP-712, Safe
   modules), not as a full transaction engine.
4. Shared data types (`NormalizedTransaction`, a universal chain adapter) are introduced only when a second chain
   actually starts. No speculative abstraction now.

## Consequences

- The next two quarters go to productization (accounts, billing, Watchtower 2.0), the signing chain's own security,
  and Solana coverage gaps (Realms, Squads v3, Bubblegum v2, Metaplex Core, Token-2022, offline signers).
- Prospects who need EVM today are told so, and their requests are recorded as demand for A22.

## Revisit

At the end of Q1 2027, or earlier if three paying customers ask for the same chain.
