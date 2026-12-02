import { DatabaseSync } from "node:sqlite";
import type { WatchState } from "./core.ts";
import type { PollTarget } from "./limits.ts";

/**
 * Watchtower persistence (built-in SQLite): which chat watches which multisig
 * or guard, the last status seen per proposal / action, and bot offsets.
 * One file, no server; `:memory:` in tests.
 */

export type TargetKind = "multisig" | "guard";

/** Pseudo chat for targets configured in the environment (the operator's own). */
export const ENV_CHAT = "env";

const NONCE_PREFIX = "nonce:";
export interface Subscription {
  chat: string;
  target: string;
  kind: TargetKind;
}

export class WatchStore {
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      create table if not exists subscriptions (chat text not null, target text not null, kind text not null, added_at integer not null, primary key (chat, target));
      create table if not exists items (target text not null, id text not null, status text not null, primary key (target, id));
      create table if not exists posture (target text primary key, level text not null);
      create table if not exists meta (key text primary key, value text not null);
    `);
  }

  subscribe(chat: string, target: string, kind: TargetKind): void {
    this.db.prepare("insert into subscriptions (chat, target, kind, added_at) values (?, ?, ?, ?) on conflict (chat, target) do update set kind = excluded.kind").run(chat, target, kind, Date.now());
  }

  unsubscribe(chat: string, target: string): boolean {
    const removed = Number(this.db.prepare("delete from subscriptions where chat = ? and target = ?").run(chat, target).changes) > 0;
    if (removed) this.pruneUnwatched();
    return removed;
  }

  /**
   * Deletes everything Watchtower holds for one chat (plan A4-06, `/forget`): its subscriptions, and the proposal
   * states of targets no other chat watches. Returns how many subscriptions were removed.
   */
  forgetChat(chat: string): number {
    const removed = Number(this.db.prepare("delete from subscriptions where chat = ?").run(chat).changes);
    if (removed) this.pruneUnwatched();
    return removed;
  }

  /** Proposal states and posture are kept only while some chat watches the target (docs/legal/retention.md). */
  private pruneUnwatched(): void {
    this.db.exec("delete from items where target not in (select target from subscriptions); delete from posture where target not in (select target from subscriptions);");
  }

  subscriptions(chat?: string): Subscription[] {
    const rows = chat ? this.db.prepare("select chat, target, kind from subscriptions where chat = ? order by added_at").all(chat) : this.db.prepare("select chat, target, kind from subscriptions order by added_at").all();
    return rows as unknown as Subscription[];
  }

  targets(): Array<{ target: string; kind: TargetKind }> {
    return this.db.prepare("select target, min(kind) as kind from subscriptions group by target").all() as unknown as Array<{ target: string; kind: TargetKind }>;
  }

  /** Targets polled each cycle, with whether the environment watches them: environment first, then oldest first (a stable order for turns). */
  pollTargets(): PollTarget[] {
    const rows = this.db.prepare("select target, min(kind) as kind, max(chat = ?) as env, min(added_at) as since from subscriptions group by target order by env desc, since, target").all(ENV_CHAT) as Array<{ target: string; kind: TargetKind; env: number }>;
    return rows.map((r) => ({ target: r.target, kind: r.kind, env: r.env === 1 }));
  }

  countForChat(chat: string): number {
    return Number((this.db.prepare("select count(*) as n from subscriptions where chat = ?").get(chat) as { n: number }).n);
  }

  isWatched(target: string): boolean {
    return this.db.prepare("select 1 from subscriptions where target = ?").get(target) !== undefined;
  }

  /** Distinct targets watched only through the bot (the environment's own do not count). */
  botTargetCount(): number {
    return Number((this.db.prepare("select count(distinct target) as n from subscriptions where target not in (select target from subscriptions where chat = ?)").get(ENV_CHAT) as { n: number }).n);
  }

  chatsFor(target: string): string[] {
    return (this.db.prepare("select chat from subscriptions where target = ?").all(target) as Array<{ chat: string }>).map((r) => r.chat);
  }

  hasBaseline(target: string): boolean {
    return this.db.prepare("select 1 from posture where target = ?").get(target) !== undefined;
  }

  state(): WatchState {
    const state: WatchState = { proposals: {}, posture: {}, nonceVotes: {} };
    for (const r of this.db.prepare("select target, id, status from items").all() as Array<{ target: string; id: string; status: string }>) {
      // Durable-nonce vote counts share the items table under a "nonce:" prefix (no schema change).
      if (r.id.startsWith(NONCE_PREFIX)) (state.nonceVotes[r.target] ??= {})[r.id.slice(NONCE_PREFIX.length)] = Number(r.status) || 0;
      else (state.proposals[r.target] ??= {})[r.id] = r.status;
    }
    for (const r of this.db.prepare("select target, level from posture").all() as Array<{ target: string; level: string }>) state.posture[r.target] = r.level;
    return state;
  }

  /** Persists what is now known about one target (all-or-nothing). */
  saveTarget(target: string, state: WatchState): void {
    const items = state.proposals[target] ?? {};
    this.db.exec("begin");
    try {
      const upsert = this.db.prepare("insert into items (target, id, status) values (?, ?, ?) on conflict (target, id) do update set status = excluded.status");
      for (const [id, status] of Object.entries(items)) upsert.run(target, id, status);
      for (const [id, count] of Object.entries(state.nonceVotes[target] ?? {})) upsert.run(target, NONCE_PREFIX + id, String(count));
      const level = state.posture[target];
      if (level !== undefined) this.db.prepare("insert into posture (target, level) values (?, ?) on conflict (target) do update set level = excluded.level").run(target, level);
      this.db.exec("commit");
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }

  getMeta(key: string): string | null {
    const r = this.db.prepare("select value from meta where key = ?").get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value").run(key, value);
  }

  close(): void {
    this.db.close();
  }
}
