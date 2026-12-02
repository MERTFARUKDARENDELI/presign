import { POST as handler } from "@/app/api/transaction/analyze/route";

/** Version 1 of POST /api/transaction/analyze (plan A3-22; docs/api/versioning.md): the same handler and checks, under a stable contract. */
export const maxDuration = 45;
export const POST = handler;
