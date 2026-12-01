import { beforeEach } from "vitest";
import { resetRpcCircuits } from "@/lib/solana/client";
import { resetSubmissionResults } from "@/lib/transaction/submissions";

// Per-instance state one test must not carry into the next (plan A3-11): a simulated outage's RPC circuits, and the
// relay results kept for resubmissions of the same signed bytes.
beforeEach(() => {
  resetRpcCircuits();
  resetSubmissionResults();
});
