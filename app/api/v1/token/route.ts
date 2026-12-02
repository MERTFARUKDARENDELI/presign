import { GET as handler } from "@/app/api/token/route";

/** Version 1 of GET /api/token (plan A3-22; docs/api/versioning.md): the same handler and checks, under a stable contract. */
export const maxDuration = 30;
export const GET = handler;
