import { POST as handler } from "@/app/api/multisig/inspect/route";

/** Version 1 of POST /api/multisig/inspect (plan A3-22; docs/api/versioning.md): the same handler and checks, under a stable contract. */
export const maxDuration = 60;
export const POST = handler;
