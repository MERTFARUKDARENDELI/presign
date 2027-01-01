/**
 * Moves the upgrade authority of Presign Guard (devnet) from one wallet to a Squads v4 multisig, and proposes
 * upgrades through it afterwards.
 *
 *   key                           new member key in the file MEMBER_KEY; prints only its address
 *   create <threshold> <member>…  new multisig without a config authority; the wallet running this must be a member
 *   propose                       proposal: upgrade authority → the multisig's vault, left for the OTHER members to approve
 *   approve [multisig number] [sha256]  approval with the key file in MEMBER_KEY; a member on another computer names the
 *                                 proposal, and an upgrade needs the hash of the build that member checked
 *   execute [sha256]              executes the approved proposal; signs as member and as the current authority
 *   propose-upgrade <buffer>      proposal: upgrade the program from a buffer the vault already owns
 *   reject <number>               votes against an open proposal, or to cancel an approved one; MEMBER_KEY or this wallet
 *   status                        current authority, multisig, last proposal
 *
 * The move uses the loader's SetAuthorityChecked INSIDE the multisig's proposal: the vault has to sign it, which it only
 * does after the threshold approved. An address the multisig does not control can therefore never become the authority,
 * and in a 2 of 3 all three members have signed something before the single wallet loses its control.
 *
 * `approve` and `execute` read the proposal from the chain first and sign only these two actions, nothing else.
 *
 * Env: SOLANA_RPC_URL (default devnet), DEMO_PAYER (keypair file), GUARD_PROGRAM_ID (default guard/Anchor.toml's),
 * UPGRADE_STATE (state file, addresses only; default ~/.presign-upgrade-authority.json). Devnet or a local validator only.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import type * as SquadsSdk from "@sqds/multisig";

// The SDK's ESM build imports a CommonJS dependency by name, which Node rejects; its CommonJS build works.
const multisig = createRequire(import.meta.url)("@sqds/multisig") as typeof SquadsSdk;

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const PROGRAM = new PublicKey(process.env.GUARD_PROGRAM_ID ?? readFileSync(new URL("../../guard/Anchor.toml", import.meta.url), "utf8").match(/\[programs\.devnet\]\s*presign_guard = "([^"]+)"/)![1]);
const PROGRAM_DATA = PublicKey.findProgramAddressSync([PROGRAM.toBuffer()], LOADER)[0];
const STATE = process.env.UPGRADE_STATE ?? join(homedir(), ".presign-upgrade-authority.json");
const conn = new Connection(RPC, "confirmed");

interface State {
  multisig?: string;
  proposal?: string;
}
const load = (): State => (existsSync(STATE) ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : {});
const save = (s: State) => writeFileSync(STATE, JSON.stringify(s, null, 2));
const keyFile = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")) as number[]));
let wallet: Keypair | undefined;
/** Read on first use: `status` needs no key. */
const payer = () => (wallet ??= keyFile(process.env.DEMO_PAYER ?? join(homedir(), ".config/solana/id.json")));

async function send(ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: signers[0].publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign(signers);
  const sig = await conn.sendTransaction(tx, { maxRetries: 5 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`Transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

/** The upgrade authority in a ProgramData account (tag 3) or a buffer (tag 1); null when there is none. */
async function authorityOf(address: PublicKey, kind: "programData" | "buffer"): Promise<{ authority: string | null; code: Buffer }> {
  const info = await conn.getAccountInfo(address);
  if (!info?.owner.equals(LOADER)) throw new Error(`${address.toBase58()} is not an account of the upgradeable loader.`);
  const [tag, option, header] = kind === "programData" ? [3, 12, 45] : [1, 4, 37];
  if (info.data.readUInt32LE(0) !== tag) throw new Error(`${address.toBase58()} is not a ${kind} account.`);
  return { authority: info.data[option] === 1 ? new PublicKey(info.data.subarray(option + 1, option + 33)).toBase58() : null, code: info.data.subarray(header) };
}

async function squad() {
  const s = load();
  if (!s.multisig) throw new Error("Run `create` first.");
  const multisigPda = new PublicKey(s.multisig);
  return { s, multisigPda, vault: multisig.getVaultPda({ multisigPda, index: 0 })[0], account: await multisig.accounts.Multisig.fromAccountAddress(conn, multisigPda) };
}

async function key() {
  if (!process.env.MEMBER_KEY) throw new Error("Set MEMBER_KEY to the file the new key goes to.");
  const member = Keypair.generate();
  writeFileSync(process.env.MEMBER_KEY, JSON.stringify(Array.from(member.secretKey)), { mode: 0o600, flag: "wx" }); // never overwrites a key
  console.log(`member address: ${member.publicKey.toBase58()}\nBack up ${process.env.MEMBER_KEY}; never send it to anyone.`);
}

async function create(args: string[]) {
  if (load().multisig) throw new Error(`A multisig is already recorded in ${STATE}.`);
  const threshold = Number(args[0]);
  const members = args.slice(1).map((a) => new PublicKey(a));
  if (!members.some((m) => m.equals(payer().publicKey))) throw new Error("The wallet running this must be one of the members.");
  if (new Set(members.map(String)).size !== members.length) throw new Error("A member is listed twice.");
  const offCurve = members.find((m) => !PublicKey.isOnCurve(m.toBytes()));
  if (offCurve) throw new Error(`${offCurve.toBase58()} is not a wallet address: no key can sign for it.`);
  // One lost key must not lock the program, and one stolen key must not control it.
  if (!Number.isInteger(threshold) || threshold < 2 || threshold >= members.length) throw new Error("The threshold must be at least 2 and below the number of members.");
  const createKey = Keypair.generate();
  const [multisigPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const { treasury } = await multisig.accounts.ProgramConfig.fromAccountAddress(conn, multisig.getProgramConfigPda({})[0]);
  await send([multisig.instructions.multisigCreateV2({ treasury, creator: payer().publicKey, multisigPda, configAuthority: null, threshold, members: members.map((key) => ({ key, permissions: multisig.types.Permissions.all() })), timeLock: 0, createKey: createKey.publicKey, rentCollector: null, memo: "Presign Guard upgrade authority" })], [payer(), createKey]);
  save({ multisig: multisigPda.toBase58() });
  // Enough devnet SOL for a member to pay for its own approvals.
  for (const m of members) if ((await conn.getBalance(m)) < 0.01 * LAMPORTS_PER_SOL) await send([SystemProgram.transfer({ fromPubkey: payer().publicKey, toPubkey: m, lamports: 0.02 * LAMPORTS_PER_SOL })], [payer()]);
  await status();
}

async function propose(instruction: (vault: PublicKey) => TransactionInstruction, memo: string, approveToo: boolean) {
  const { s, multisigPda, vault, account } = await squad();
  const transactionIndex = BigInt(account.transactionIndex.toString()) + 1n;
  const transactionMessage = new TransactionMessage({ payerKey: vault, recentBlockhash: (await conn.getLatestBlockhash()).blockhash, instructions: [instruction(vault)] });
  await send(
    [
      multisig.instructions.vaultTransactionCreate({ multisigPda, transactionIndex, creator: payer().publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage, memo }),
      multisig.instructions.proposalCreate({ multisigPda, creator: payer().publicKey, transactionIndex }),
      ...(approveToo ? [multisig.instructions.proposalApprove({ multisigPda, transactionIndex, member: payer().publicKey })] : []),
    ],
    [payer()],
  );
  save({ ...s, proposal: transactionIndex.toString() });
  await status();
}

async function proposeMove() {
  const { authority } = await authorityOf(PROGRAM_DATA, "programData");
  if (authority !== payer().publicKey.toBase58()) throw new Error(`The upgrade authority is ${authority ?? "none"}, not this wallet.`);
  await propose(
    (vault) =>
      new TransactionInstruction({
        programId: LOADER,
        keys: [
          { pubkey: PROGRAM_DATA, isSigner: false, isWritable: true },
          { pubkey: payer().publicKey, isSigner: true, isWritable: false },
          { pubkey: vault, isSigner: true, isWritable: false },
        ],
        data: Buffer.from([7, 0, 0, 0]), // SetAuthorityChecked
      }),
    "Move the Presign Guard upgrade authority to this multisig",
    false, // the approvals must come from the other members: each of them proves that its key works
  );
}

async function proposeUpgrade(args: string[]) {
  const buffer = new PublicKey(args[0]);
  const { vault, multisigPda, account } = await squad();
  const open = await openProposals(multisigPda, BigInt(account.transactionIndex.toString()));
  if (open.length) throw new Error(`Proposal ${open.map((i) => `#${i}`).join(", ")} is still open; execute or \`reject\` it first.`);
  const [program, source] = [await authorityOf(PROGRAM_DATA, "programData"), await authorityOf(buffer, "buffer")];
  if (program.authority !== vault.toBase58()) throw new Error("The multisig's vault is not the upgrade authority.");
  if (source.authority !== vault.toBase58()) throw new Error("Give the buffer to the vault first: whoever owns it can change it after the members approved.");
  console.log(`buffer ${buffer.toBase58()}: ${source.code.length} bytes, sha256 ${createHash("sha256").update(source.code).digest("hex")}`);
  await propose(
    () =>
      new TransactionInstruction({
        programId: LOADER,
        keys: [
          { pubkey: PROGRAM_DATA, isSigner: false, isWritable: true },
          { pubkey: PROGRAM, isSigner: false, isWritable: true },
          { pubkey: buffer, isSigner: false, isWritable: true },
          { pubkey: payer().publicKey, isSigner: false, isWritable: true }, // gets the buffer's rent back
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: vault, isSigner: true, isWritable: false },
        ],
        data: Buffer.from([3, 0, 0, 0]), // Upgrade
      }),
    "Upgrade Presign Guard",
    true,
  );
}

/** Proposals that can still be approved or executed, except `index`. Squads executes an approved one at any later time. */
async function openProposals(multisigPda: PublicKey, last: bigint, index?: bigint): Promise<bigint[]> {
  const others = Array.from({ length: Number(last) }, (_, i) => BigInt(i + 1)).filter((i) => i !== index);
  const open: bigint[] = [];
  for (let at = 0; at < others.length; at += 100) {
    const slice = others.slice(at, at + 100);
    const infos = await conn.getMultipleAccountsInfo(slice.map((transactionIndex) => multisig.getProposalPda({ multisigPda, transactionIndex })[0]));
    infos.forEach((info, i) => {
      if (info && !["Rejected", "Executed", "Cancelled"].includes(multisig.accounts.Proposal.fromAccountInfo(info)[0].status.__kind)) open.push(slice[i]);
    });
  }
  return open;
}

/** Reads the proposal from the chain and throws unless it is exactly the authority move or an upgrade to the build `sha256`. */
async function checkProposal(index: bigint, sha256?: string) {
  const { multisigPda, vault, account } = await squad();
  const refuse = (why: string): never => {
    throw new Error(`Not signed: ${why}`);
  };
  if (!account.configAuthority.equals(PublicKey.default)) refuse("the multisig has a config authority, which can change its members alone.");
  if (account.threshold < 2 || account.threshold >= account.members.length) refuse(`the multisig is ${account.threshold} of ${account.members.length}.`);
  const tx = await multisig.accounts.VaultTransaction.fromAccountAddress(conn, multisig.getTransactionPda({ multisigPda, index })[0]);
  const { accountKeys, instructions, addressTableLookups } = tx.message;
  if (tx.vaultIndex !== 0 || instructions.length !== 1 || addressTableLookups.length) refuse("the proposal is not a single instruction of the multisig's first vault.");
  const [ix] = instructions;
  const keys = Array.from(ix.accountIndexes, (i) => accountKeys[i].toBase58());
  const is = (tag: number, expected: (PublicKey | string)[]) => accountKeys[ix.programIdIndex].equals(LOADER) && Buffer.from(ix.data).equals(Buffer.from([tag, 0, 0, 0])) && keys.length === expected.length && expected.every((k, i) => k.toString() === keys[i]);
  const { authority } = await authorityOf(PROGRAM_DATA, "programData");
  console.log(`multisig ${multisigPda.toBase58()}: ${account.threshold} of ${account.members.length}, members ${account.members.map((m) => m.key.toBase58()).join(", ")}`);
  if (authority && is(7, [PROGRAM_DATA, authority, vault])) return console.log(`proposal #${index}: move the upgrade authority of ${PROGRAM.toBase58()} from ${authority} to this multisig's vault ${vault.toBase58()}`);
  if (!is(3, [PROGRAM_DATA, PROGRAM, keys[2], keys[3], SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY, vault])) refuse("the proposal is neither the authority move nor an upgrade of this program.");
  const buffer = await authorityOf(new PublicKey(keys[2]), "buffer");
  const actual = createHash("sha256").update(buffer.code).digest("hex");
  console.log(`proposal #${index}: upgrade ${PROGRAM.toBase58()} from buffer ${keys[2]}, sha256 ${actual}; the buffer's rent goes to ${keys[3]}`);
  if (buffer.authority !== vault.toBase58()) refuse("the buffer is not owned by the vault, so its owner can still change it.");
  // An upgrade closes its buffer. Whoever holds the buffer's key can then create it again with other code, and a second
  // approved proposal for the same address would install that. So only one proposal may be open at a time.
  const open = await openProposals(multisigPda, BigInt(account.transactionIndex.toString()), index);
  if (open.length) refuse(`proposal ${open.map((i) => `#${i}`).join(", ")} is still open; execute or \`reject\` it first.`);
  if (sha256 !== actual) refuse("add the sha256 of the build you checked yourself; it must equal the buffer's.");
}

async function approve(args: string[]) {
  const sha256 = args.length % 2 ? args.at(-1) : undefined;
  args = args.slice(0, args.length - (args.length % 2));
  if (args.length === 2 && !load().multisig) save({ multisig: new PublicKey(args[0]).toBase58(), proposal: BigInt(args[1]).toString() });
  if (args.length && (args[0] !== load().multisig || args[1] !== load().proposal)) throw new Error(`${STATE} records another proposal.`);
  if (!process.env.MEMBER_KEY) throw new Error("Set MEMBER_KEY to the member's keypair file.");
  const member = keyFile(process.env.MEMBER_KEY);
  const { s, multisigPda } = await squad();
  if (!s.proposal) throw new Error("There is no proposal.");
  await checkProposal(BigInt(s.proposal), sha256);
  await send([multisig.instructions.proposalApprove({ multisigPda, transactionIndex: BigInt(s.proposal), member: member.publicKey })], [member]);
  console.log(`approved by ${member.publicKey.toBase58()}`);
  await status();
}

async function reject(args: string[]) {
  const { multisigPda } = await squad();
  const transactionIndex = BigInt(args[0]);
  const member = process.env.MEMBER_KEY ? keyFile(process.env.MEMBER_KEY) : payer();
  const { status: state } = await multisig.accounts.Proposal.fromAccountAddress(conn, multisig.getProposalPda({ multisigPda, transactionIndex })[0]);
  const vote = state.__kind === "Approved" ? multisig.instructions.proposalCancel : multisig.instructions.proposalReject;
  await send([vote({ multisigPda, transactionIndex, member: member.publicKey })], [member]);
  const after = await multisig.accounts.Proposal.fromAccountAddress(conn, multisig.getProposalPda({ multisigPda, transactionIndex })[0]);
  console.log(`proposal #${transactionIndex}: ${after.status.__kind}, ${after.rejected.length} against, ${after.cancelled.length} to cancel`);
}

async function execute(args: string[]) {
  const { s, multisigPda } = await squad();
  if (!s.proposal) throw new Error("There is no proposal.");
  await checkProposal(BigInt(s.proposal), args[0]);
  const { instruction } = await multisig.instructions.vaultTransactionExecute({ connection: conn, multisigPda, transactionIndex: BigInt(s.proposal), member: payer().publicKey });
  console.log(`executed: ${await send([instruction], [payer()])}`);
  await status();
}

async function status() {
  const { authority } = await authorityOf(PROGRAM_DATA, "programData");
  console.log(`program ${PROGRAM.toBase58()}\nupgrade authority: ${authority ?? "none"}`);
  if (!load().multisig) return;
  const { s, multisigPda, vault, account } = await squad();
  console.log(`multisig ${multisigPda.toBase58()}: ${account.threshold} of ${account.members.length}, ${account.configAuthority.equals(PublicKey.default) ? "no config authority" : `config authority ${account.configAuthority.toBase58()}`}, members ${account.members.map((m) => m.key.toBase58()).join(", ")}`);
  console.log(`vault ${vault.toBase58()} ${authority === vault.toBase58() ? "IS" : "is NOT"} the upgrade authority`);
  if (!s.proposal) return;
  const p = await multisig.accounts.Proposal.fromAccountAddress(conn, multisig.getProposalPda({ multisigPda, transactionIndex: BigInt(s.proposal) })[0]);
  console.log(`proposal #${s.proposal}: ${p.status.__kind}, approved by ${p.approved.length} of ${account.threshold} needed`);
}

const local = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(RPC);
if (!local && (await conn.getGenesisHash()) !== DEVNET_GENESIS) throw new Error("This script runs on devnet or a local validator only.");
const [step = "status", ...args] = process.argv.slice(2);
const steps: Record<string, () => Promise<void>> = { key, create: () => create(args), propose: proposeMove, approve: () => approve(args), reject: () => reject(args), execute: () => execute(args), "propose-upgrade": () => proposeUpgrade(args), status };
if (!steps[step]) {
  console.error(`Unknown step "${step}". Steps: ${Object.keys(steps).join(", ")}`);
  process.exit(1);
}
try {
  await steps[step]();
} catch (e) {
  console.error(`failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
