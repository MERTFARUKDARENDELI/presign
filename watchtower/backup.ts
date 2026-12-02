/**
 * Consistent copy of Watchtower's SQLite database, safe while the service runs (plan A1-14).
 *
 *   node watchtower/backup.ts [database] [backup file]
 *
 * Defaults: the database is $WATCH_DB (or .watchtower.db); the backup goes next to it as
 * <database>.backup-<UTC time>.db. Uses SQLite's VACUUM INTO, which reads one consistent snapshot, then checks the
 * copy's integrity. Never overwrites an existing file. Restore: stop the service, copy the backup over the database
 * file, start the service (docs/ops/backups.md).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export interface BackupResult {
  source: string;
  target: string;
  integrity: string;
  rows: Record<string, number>;
}

export function backupDatabase(source: string, target: string): BackupResult {
  if (!existsSync(source)) throw new Error(`No database at ${source}`);
  if (existsSync(target)) throw new Error(`Refusing to overwrite ${target}`);
  const db = new DatabaseSync(source);
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
  const copy = new DatabaseSync(target);
  try {
    const integrity = String((copy.prepare("PRAGMA integrity_check").get() as { integrity_check: unknown }).integrity_check);
    const rows: Record<string, number> = {};
    const tables = copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
    for (const { name } of tables) rows[name] = Number((copy.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n);
    return { source, target, integrity, rows };
  } finally {
    copy.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const source = process.argv[2] ?? process.env.WATCH_DB ?? ".watchtower.db";
  const target = process.argv[3] ?? `${source}.backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
  try {
    const r = backupDatabase(source, target);
    console.log(`Backup written: ${r.target}`);
    console.log(`Integrity: ${r.integrity}`);
    for (const [table, n] of Object.entries(r.rows)) console.log(`  ${table}: ${n} rows`);
    if (r.integrity !== "ok") process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
