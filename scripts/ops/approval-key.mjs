// The approval signing key (plan A2-04): generate one, or show the public half of the one in your environment.
//
//   node scripts/ops/approval-key.mjs | vercel env add PRESIGN_APPROVAL_SIGNING_KEY production
//       Generates a new Ed25519 key. The private seed goes to stdout only, so piped like this it lands in Vercel's
//       Production environment without being shown. The public key and key id go to the terminal (stderr): pin the
//       public key in extension/src/lib/approval-keys.ts for that deployment's origin. Mark the variable Sensitive.
//       stdout as a terminal is refused, so the seed is not left on screen or in scrollback by accident.
//
//   node scripts/ops/approval-key.mjs --public
//       Reads PRESIGN_APPROVAL_SIGNING_KEY from the environment and prints only its public key and key id (the same
//       id the server logs), to check which key a deployment holds or to pin it again. Never prints the seed.
//
// Rotation: pin the new public key next to the old one, release the extension, then switch the server's key, then
// remove the old public key in the next release (docs/ops/secrets.md).
import { createHash, randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";

const keyId = (pub) => createHash("sha256").update(pub).digest("base64url").slice(0, 16);
const describe = (seed) => {
  const pub = ed25519.getPublicKey(seed);
  return `public key (pin in extension/src/lib/approval-keys.ts): ${Buffer.from(pub).toString("base64")}\nkey id (in server logs):                              ${keyId(pub)}\n`;
};

if (process.argv.includes("--public")) {
  const raw = process.env.PRESIGN_APPROVAL_SIGNING_KEY?.trim() ?? "";
  const seed = /^[A-Za-z0-9+/_-]+={0,2}$/.test(raw) ? Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64") : Buffer.alloc(0);
  if (seed.length !== 32) {
    process.stderr.write("PRESIGN_APPROVAL_SIGNING_KEY is not set to a 32-byte key in base64 in this environment.\n");
    process.exit(1);
  }
  process.stdout.write(describe(seed));
  process.exit(0);
}

if (process.stdout.isTTY) {
  process.stderr.write("Refusing to print a private signing key to the terminal. Pipe it into the secret store, for example:\n  node scripts/ops/approval-key.mjs | vercel env add PRESIGN_APPROVAL_SIGNING_KEY production\n");
  process.exit(2);
}
const seed = randomBytes(32);
process.stderr.write(describe(seed));
process.stdout.write(seed.toString("base64"));
