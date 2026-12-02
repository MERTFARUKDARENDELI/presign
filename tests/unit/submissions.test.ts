import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSharedStoreCircuit } from "@/lib/api/shared-store";
import { previousSubmission, rememberSubmission, RESULT_TTL_MS } from "@/lib/transaction/submissions";

// Plan A3-11: relay results are kept per exact signed bytes and kind, for a while, where single use is held.
const A = Buffer.from("signed transaction A").toString("base64");
const B = Buffer.from("signed transaction B").toString("base64");
const result = { signature: "sig-a", status: "confirmed" as const, error: null };

beforeEach(() => resetSharedStoreCircuit());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("relay results for resubmissions (plan A3-11)", () => {
  it("in memory (development): the same bytes and kind only, until the result expires", async () => {
    const now = 1_000_000;
    await rememberSubmission("tx", A, result, now);
    expect(await previousSubmission("tx", A, now + 1)).toEqual(result);
    expect(await previousSubmission("tx", B, now + 1)).toBeNull();
    expect(await previousSubmission("cleanup", A, now + 1)).toBeNull();
    expect(await previousSubmission("tx", A, now + RESULT_TTL_MS + 1)).toBeNull();
    expect(await previousSubmission("tx", "", now)).toBeNull();
  });

  it("with a shared store: kept there with an expiry; a stored value that is not a relay result is ignored; a store that does not answer means no shortcut", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://store.example.com");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t".repeat(32));
    const kv = new Map<string, string>();
    const sent: unknown[] = [];
    let up = true;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      if (!up) throw new TypeError("fetch failed");
      const cmd = JSON.parse(String(init.body)) as string[];
      sent.push(cmd);
      if (cmd[0] === "SET") {
        kv.set(cmd[1], cmd[2]);
        return new Response(JSON.stringify({ result: "OK" }));
      }
      return new Response(JSON.stringify({ result: kv.get(cmd[1]) ?? null }));
    }));
    await rememberSubmission("tx", A, result);
    expect(sent[0]).toEqual(["SET", expect.stringMatching(/^presign:submitted:tx:[0-9a-f]{64}$/), JSON.stringify(result), "PX", String(RESULT_TTL_MS)]);
    expect(await previousSubmission("tx", A)).toEqual(result);
    expect(await previousSubmission("tx", B)).toBeNull();
    kv.set([...kv.keys()][0], JSON.stringify({ signature: 1, status: "maybe" }));
    expect(await previousSubmission("tx", A)).toBeNull();
    up = false;
    expect(await previousSubmission("tx", A)).toBeNull();
    await expect(rememberSubmission("tx", B, result)).resolves.toBeUndefined();
  });

  it("production without a store keeps nothing (single use is refused there anyway)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("KV_REST_API_URL", "");
    vi.stubEnv("PRESIGN_SINGLE_INSTANCE", "");
    await rememberSubmission("tx", A, result);
    expect(await previousSubmission("tx", A)).toBeNull();
  });
});
