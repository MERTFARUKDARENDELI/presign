# API versions and deprecation (plan A3-22)

## Version 1

Third parties (bots, agents, backends) should call the versioned endpoints:

| Endpoint | What it does |
|---|---|
| `POST /api/v1/transaction/analyze` | Analyze a transaction before signing: verdict, completeness, signals and the automation gate |
| `POST /api/v1/multisig/inspect` | Inspect a Squads proposal, a multisig or a Presign Guard |
| `GET /api/v1/token?mint=…` | Risk of a token mint |
| `GET /api/v1/health` | Which capabilities the deployment has (never a secret) |

The contract is the OpenAPI document at [`/openapi.json`](../../public/openapi.json) (also on each deployment:
`https://presign-app.vercel.app/openapi.json`). Its request schemas are generated from the schemas the server
validates with, and a test fails when the published file drifts from the code (`tests/unit/openapi.test.ts`). After a
contract change, regenerate it with `UPDATE_OPENAPI=1 npx vitest run tests/unit/openapi.test.ts` and review the diff.

The v1 routes run the same handlers as the unversioned ones, with the same checks and the same rate limits.

## What can change within v1

Without a new version:
- new optional request fields;
- new response fields, including new fields inside `risk`, `inspection` and `overview`;
- new signal codes. **Callers must ignore what they do not know.**

Never within v1:
- removing or renaming a documented field;
- changing a documented field's type or meaning;
- adding a value to the `gate` enum (`block`, `require_human_review`, `no_known_risk`) or to the verdict levels.

An automated signer may proceed on its own only on `gate: "no_known_risk"`. Every other value, and an error, means a
person decides or nothing is signed.

## Breaking changes and deprecation

A breaking change ships as `/api/v2`. Version 1 then keeps answering for at least **6 months**, with `Deprecation` and
`Sunset` response headers and a note in the README and the changelog. Callers registered through API keys (plan
A3-07) are told directly.

## The unversioned endpoints

`/api/*` without a version stays. Presign's own clients use it: the web app, the browser extension, Watchtower and the
MCP server. It may change together with those clients. Third parties should not depend on it.
