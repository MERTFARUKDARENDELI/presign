import { GET as handler } from "@/app/api/health/route";

/** Version 1 of GET /api/health (plan A3-22; docs/api/versioning.md): the same handler and checks, under a stable contract. */
export const GET = handler;
