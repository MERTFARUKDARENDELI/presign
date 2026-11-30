import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupDatabase } from "../../watchtower/backup";
import { ENV_CHAT, WatchStore } from "../../watchtower/store";

// Plan A1-14: Watchtower's subscriptions live in one SQLite file on a Railway volume; a backup must be consistent
// while the service runs, and a restore must bring the subscriptions back.
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "presign-wt-backup-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Watchtower database backup", () => {
  it("copies a live database consistently: the copy opens as a store with the same subscriptions", () => {
    const file = path.join(dir, "watchtower.db");
    const live = new WatchStore(file);
    live.subscribe("chat-1", "8g9Mi9WKhBCXxj9NVDHDyDA83GY8SKR2jz63XV92kLKe", "multisig");
    live.subscribe(ENV_CHAT, "A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS", "guard");
    live.setMeta("telegram_offset", "42");

    // The service keeps its connection open during the backup.
    const target = path.join(dir, "watchtower.backup.db");
    const r = backupDatabase(file, target);
    live.subscribe("chat-2", "late-target", "multisig"); // written after the snapshot: not in the copy
    live.close();

    expect(r.integrity).toBe("ok");
    expect(Object.values(r.rows).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(3);
    const restored = new WatchStore(target);
    expect(restored.subscriptions().map((s) => s.target).sort()).toEqual(["8g9Mi9WKhBCXxj9NVDHDyDA83GY8SKR2jz63XV92kLKe", "A8cpj1d7zxF3T9kZzVn2wkEueGxqGVgd9VaqBA54EDRS"]);
    expect(restored.getMeta("telegram_offset")).toBe("42");
    restored.close();
  });

  it("never overwrites an existing file and refuses a missing database", () => {
    const file = path.join(dir, "watchtower.db");
    new WatchStore(file).close();
    const target = path.join(dir, "taken.db");
    new WatchStore(target).close();
    expect(() => backupDatabase(file, target)).toThrow(/Refusing to overwrite/);
    expect(() => backupDatabase(path.join(dir, "missing.db"), path.join(dir, "out.db"))).toThrow(/No database/);
  });
});
