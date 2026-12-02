// Packages the PRODUCTION extension build (extension/dist, from `npm run build:extension`) into a versioned zip with
// SHA-256 checksums, so users and reviewers can tell exactly which build they run (audit 2026-10-18, CI-006).
// Publishes nothing: no release, no tag, no upload. Output: extension/release/ (ignored by git).
//   presign-extension-<version>.zip   deterministic (sorted entries, fixed timestamps, stored): same build, same hash
//   SHA256SUMS                        the zip and every file inside it (`sha256sum -c SHA256SUMS` from extension/release)
// Usage: npm run package:extension
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "extension", "dist");
const outDir = path.join(root, "extension", "release");

const manifest = JSON.parse(await readFile(path.join(dist, "manifest.json"), "utf8").catch(() => {
  throw new Error("No extension build: run `npm run build:extension` first.");
}));
// A development build accepts a Presign on localhost, where any local project could listen: never package it.
if (JSON.stringify(manifest).includes("localhost")) throw new Error("extension/dist is a development build (it lists localhost). Run `npm run build:extension` (production) first.");
const version = manifest.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Unexpected manifest version: ${version}`);

async function filesOf(dir, base = dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await filesOf(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const u16 = (n) => Buffer.from([n & 0xff, (n >>> 8) & 0xff]);
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
// 1980-01-01 00:00 in DOS time/date: fixed, so the archive depends on the files only.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

const names = await filesOf(dist);
const local = [];
const central = [];
let offset = 0;
const sums = [];
for (const name of names) {
  const data = await readFile(path.join(dist, name));
  const nameBuf = Buffer.from(name, "utf8");
  const crc = crc32(data);
  sums.push(`${sha256(data)}  ../dist/${name}`);
  // Stored (method 0), UTF-8 names (flag 0x0800).
  const header = Buffer.concat([u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(DOS_TIME), u16(DOS_DATE), u32(crc), u32(data.length), u32(data.length), u16(nameBuf.length), u16(0), nameBuf]);
  local.push(header, data);
  central.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(DOS_TIME), u16(DOS_DATE), u32(crc), u32(data.length), u32(data.length), u16(nameBuf.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nameBuf]));
  offset += header.length + data.length;
}
const centralBuf = Buffer.concat(central);
const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(names.length), u16(names.length), u32(centralBuf.length), u32(offset), u16(0)]);
const zip = Buffer.concat([...local, centralBuf, end]);

await mkdir(outDir, { recursive: true });
const zipName = `presign-extension-${version}.zip`;
await writeFile(path.join(outDir, zipName), zip);
await writeFile(path.join(outDir, "SHA256SUMS"), `${sha256(zip)}  ${zipName}\n${sums.join("\n")}\n`);
console.log(`Packaged ${names.length} files: extension/release/${zipName} (sha256 ${sha256(zip)}) and SHA256SUMS. Nothing was published.`);
