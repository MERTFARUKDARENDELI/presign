# Security policy

Presign is a pre-sign security review for Solana wallets and Squads multisigs. Reports of vulnerabilities in Presign
itself are welcome — in particular anything that lets a request reach a wallet without review, makes an incomplete or
unverifiable analysis look complete or safe, binds an approval to bytes other than the ones reviewed, or lets an
untrusted page, memo, IDL or token metadata steer a verdict.

## Reporting

Report privately through GitHub: **[Report a vulnerability](https://github.com/MERTFARUKDARENDELI/presign/security/advisories/new)**
(the repository's Security tab). Only the maintainers see the report. Please do not put exploit details in a public
issue, pull request or social media post.

Please include what you tested (web app, browser extension build, MCP server, Watchtower, Presign Guard), the
version or commit, steps to reproduce, and the impact you observed. Test only against your own deployments, devnet,
or a local validator; never against other people's funds or wallets.

## Scope and status

- Web application and API (`app/`, `lib/`), browser extension (`extension/`), MCP server (`mcp/`), Watchtower
  (`watchtower/`).
- Presign Guard (`guard/`) is **unaudited** and deployed on **devnet only**. The source is ahead of the deployed
  program (see `guard/DESIGN.md`).
- Presign's verdicts are evidence for a human decision, not a guarantee. Limits are documented in
  [`docs/security/threat-coverage.md`](docs/security/threat-coverage.md).

## Disclosure

Reports are handled and fixed in private first; the fix and an advisory are published afterwards, crediting the
reporter unless they prefer otherwise. We acknowledge a report within 3 business days and send a first assessment
within 10 business days.

## security.txt

Served at `/.well-known/security.txt` from `public/.well-known/security.txt` (RFC 9116). Its `Expires` date is
renewed every year, and its `Canonical` URL changes with the production domain.
