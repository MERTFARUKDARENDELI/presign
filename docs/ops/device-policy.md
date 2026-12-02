# Device and account policy for everyone with write access

Presign's own infrastructure is part of its attack surface. In 2026, Binance's signing service was reached through
compromised employee devices (fake job interviews, a tampered install, an internal AI tool). Drift's council
members were social-engineered for months. A pushed commit to `main` deploys Presign to production, so a developer
laptop is a production credential.

## Every device used for Presign

- Full-disk encryption on (BitLocker / FileVault / LUKS); screen lock within 5 minutes.
- Operating system and browser updated automatically; Windows Defender (or another EDR) on and not excluded from
  the project folder.
- A separate browser profile for admin consoles (GitHub, Vercel, Railway, Upstash, Helius, Anthropic, Google,
  registrar), with no unknown extensions. Wallet extensions never live in that profile.
- No production secrets on the device. `.env.local` holds development or devnet values only; production values
  live in the Vercel / Railway dashboards (`docs/ops/secrets.md`).
- Hardware security keys (FIDO2) on every account above, two per person; no SMS second factor.

## Installing and running code

- `npm config set ignore-scripts true` in your user npm config. Run `npm rebuild <package>` for the few packages
  that need an install script, after checking what the script does. CI keeps its own setting.
- Code you did not write is run only in a disposable VM or container, never on the host. That includes
  "take-home tasks" from recruiters, repositories sent in a chat, and demo projects from a call.
- Do not install editor or browser extensions, CLI tools or "meeting updates" from links in messages. Get them from
  the official store or the vendor's site, typed by hand.

## People and messages

- Unexpected job offers, investor calls, "partnership" requests and support staff that ask you to install or run
  something are the opening move of the attacks above. Verify the person through a channel you already had.
- Nobody from Presign will ever ask for a seed phrase, a private key or a session token, and nobody may ask a
  co-founder to approve a change "urgently, without CI".
- A request to sign something (a transaction, a multisig vote, a Guard action) is checked in Presign first,
  including requests from a co-founder.

## When something feels wrong

Disconnect the device from the network, do not wipe it (evidence), and follow `docs/ops/incident-response.md`
from a different device.

## Leaving the team

The same day: remove from GitHub, Vercel, Railway, Upstash and every provider; rotate every secret the person could
see (`docs/ops/secrets.md`); review the deployments and commits of the last 30 days.
