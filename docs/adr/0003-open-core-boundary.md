# ADR-003: What stays open source, what stays hosted

- **Status:** Proposed (2026-11-30). Needs both founders' approval.
- **Deciders:** Mert Faruk Darendeli, Tarık Köseler

## Context

The repository is public under Apache-2.0. For a security tool, open code builds trust: anyone can check what the
rules do and that keys never reach the server.

The business plan sells a hosted Team tier, an API/MCP gate and enterprise work, though. Some planned assets lose
value or create risk if published:
- threat-intelligence data, curated from incidents and possibly licensed from providers who forbid redistribution;
- customer data;
- private strategy notes.

## Decision

1. **Open (this repository, Apache-2.0):**
   - the decoders, rules, risk engine and gate;
   - the browser extension, Presign Guard, Watchtower's core, the MCP server;
   - the public documentation;
   - the incident log with public sources (`docs/research/`).

   A self-hosted deployment keeps working from this code alone.
2. **Hosted, not in this repository:**
   - organization, billing and admin code for the paid tiers, if it becomes more than thin glue;
   - threat-intelligence data (indicators, clusters, provider data), loaded at runtime from the database. Only the
     data model and adapters are open;
   - per-customer configuration, audit logs and alert history.
3. **Never in the repository:**
   - secrets and keys;
   - customer data;
   - internal planning notes (`docs/internal/`, excluded locally);
   - private competition material (`docs/colosseum/`).
4. **Detection logic stays public.** An attacker can read the rules, but so can every defender and auditor, and
   hidden rules would undermine the "evidence, not scores" promise. Evasion is countered with simulation, behavior
   monitoring and threat data, not secrecy.
5. **Licences of anything added later are checked before it is used** (plan item A4-07). Data under a
   no-redistribution licence stays in the hosted part.

## Consequences

- Contributions stay welcome under Apache-2.0. A contributor agreement is decided with the founders' agreement
  (plan item A4-02).
- The hosted tiers compete on operation (alerts, policies per team, audit log, threat data, support), not on hidden
  code.

## Revisit

When the first paid feature is built, or if a provider's licence requires a different split.
