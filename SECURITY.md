# Security policy

Presign is a pre-sign security review for Solana wallets and Squads multisigs. Reports of vulnerabilities in Presign
itself are welcome — in particular anything that lets a request reach a wallet without review, makes an incomplete or
unverifiable analysis look complete or safe, binds an approval to bytes other than the ones reviewed, or lets an
untrusted page, memo, IDL or token metadata steer a verdict.

## Reporting

**Contact: TODO (owner input required).** No security contact address has been published yet. Until one is, do not
put exploit details in a public GitHub issue; open an issue that only asks for a private channel, without details.

Please include what you tested (web app, browser extension build, MCP server, Watchtower, Presign Guard), the
version or commit, steps to reproduce, and the impact you observed. Test only against your own deployments, devnet,
or a local validator; never against other people's funds or wallets.

## Scope and status

- Web application and API (`app/`, `lib/`), browser extension (`extension/`), MCP server (`mcp/`), Watchtower
  (`watchtower/`).
- Presign Guard (`guard/`) is **unaudited** and deployed on **devnet only**. The source is ahead of the deployed
  program (see `guard/DESIGN.md`).
- Presign's verdicts are evidence for a human decision, not a guarantee. Limits are documented in
  `docs/threat-coverage.md`.

## Disclosure

Reports are acknowledged and fixed in private first; the fix and an advisory are published afterwards, crediting the
reporter unless they prefer otherwise. Response times: TODO (owner input required).

## security.txt

A template for `/.well-known/security.txt` is in `docs/security/security.txt`. It is **not served yet**: it needs a
real contact address and an expiry date, after which it can be copied to `public/.well-known/security.txt`.
