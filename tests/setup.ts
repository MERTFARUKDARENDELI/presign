import { beforeEach } from "vitest";

// Per-instance state one test must not carry into the next (plan A3-11): a simulated outage's RPC circuits, and the
// relay results kept for resubmissions of the same signed bytes. Imported inside the hook, after the test file has
// registered its vi.mock() calls: importing these modules here at load time would bind their dependencies first.
beforeEach(async () => {
  const [{ resetRpcCircuits }, { resetSubmissionResults }] = await Promise.all([import("@/lib/solana/client"), import("@/lib/transaction/submissions")]);
  resetRpcCircuits();
  resetSubmissionResults();
});
