import { z } from "zod";
import { withPolicy } from "@/lib/policy/schema";
import { multisigInspectSchema, publicKeySchema, transactionInputSchema } from "@/lib/validation/schemas";

/**
 * The OpenAPI document of Presign's versioned API (plan A3-22; docs/api/versioning.md), published as
 * public/openapi.json. Request bodies are generated from the same zod schemas the routes validate with, so the
 * document cannot drift from what the server accepts (tests/unit/openapi.test.ts compares the published file).
 * Responses describe the envelope and the fields automated callers rely on (the gate, the risk level and status, the
 * signals); everything else in a result may grow without a new version.
 */
export const API_VERSION = "1";

const schema = (s: z.ZodType) => z.toJSONSchema(s, { target: "openapi-3.0", unrepresentable: "any", io: "input" });

const LEVELS = ["SAFE", "LOW", "MEDIUM", "HIGH", "CRITICAL", "UNKNOWN"];
const STATUSES = ["COMPLETE", "PARTIAL", "INSUFFICIENT_DATA", "UNAVAILABLE"];

const risk = {
  type: "object",
  required: ["level", "status", "signals"],
  properties: {
    level: { type: "string", enum: LEVELS, description: "Deterministic verdict. UNKNOWN when it could not be established, never SAFE." },
    status: { type: "string", enum: STATUSES, description: "How complete the analysis was. PARTIAL or worse never yields the gate no_known_risk." },
    score: { type: "number", nullable: true },
    signals: { type: "array", items: { type: "object", required: ["code", "severity", "title"], properties: { code: { type: "string" }, severity: { type: "string", enum: LEVELS.slice(1, 5) }, title: { type: "string" } } } },
  },
};
const gate = { type: "string", enum: ["block", "require_human_review", "no_known_risk"], description: "For automated signers: block means do not sign; only no_known_risk may proceed without a person." };

const envelope = (data: object) => ({
  type: "object",
  required: ["success", "data", "error"],
  properties: {
    success: { type: "boolean" },
    data: { ...data, nullable: true },
    error: { type: "object", nullable: true, required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" }, details: { type: "object" } } },
  },
});
const errors = {
  "400": { description: "Invalid input (error.code INVALID_INPUT)." },
  "429": { description: "Rate limited; see Retry-After." },
  "500": { description: "Unexpected error; no internal detail is returned." },
  "502": { description: "An upstream provider (RPC) failed; the result is unavailable, never safe." },
};
const json = (s: object) => ({ "application/json": { schema: s } });

export function openApiDocument() {
  return {
    openapi: "3.0.3",
    info: {
      title: "Presign API",
      version: API_VERSION,
      description:
        "Know exactly what you sign. Deterministic, evidence-based analysis of Solana transactions and Squads proposals before they are signed. Presign never signs and never holds keys for you. Versioning and deprecation: docs/api/versioning.md.",
    },
    servers: [{ url: "https://presign-app.vercel.app", description: "mainnet-beta" }, { url: "https://presign-devnet.vercel.app", description: "devnet" }],
    paths: {
      "/api/v1/transaction/analyze": {
        post: {
          summary: "Analyze a transaction (serialized base64/base58, or a signature) before signing",
          requestBody: { required: true, content: json(schema(transactionInputSchema.extend(withPolicy))) },
          responses: { "200": { description: "The analysis.", content: json(envelope({ type: "object", required: ["risk", "gate"], properties: { risk, gate } })) }, ...errors },
        },
      },
      "/api/v1/multisig/inspect": {
        post: {
          summary: "Inspect a Squads proposal, a multisig or a Presign Guard",
          requestBody: { required: true, content: json(schema(multisigInspectSchema.extend(withPolicy))) },
          responses: {
            "200": {
              description: "kind proposal or guard-action carries an inspection with risk and gate; multisig and guard carry a setup overview.",
              content: json(envelope({ type: "object", required: ["kind"], properties: { kind: { type: "string", enum: ["proposal", "multisig", "guard", "guard-action"] }, inspection: { type: "object", properties: { risk, gate } }, overview: { type: "object" } } })),
            },
            ...errors,
          },
        },
      },
      "/api/v1/token": {
        get: {
          summary: "Risk of a token mint",
          parameters: [{ name: "mint", in: "query", required: true, schema: schema(publicKeySchema) }],
          responses: { "200": { description: "The token's risk.", content: json(envelope({ type: "object", required: ["mint", "risk"], properties: { mint: { type: "string" }, risk } })) }, ...errors },
        },
      },
      "/api/v1/health": {
        get: {
          summary: "Which capabilities this deployment has (never a secret)",
          responses: { "200": { description: "Capability status.", content: json(envelope({ type: "object", properties: { environment: { type: "string" }, cluster: { type: "string" }, ai: { type: "object" } } })) }, "429": errors["429"] },
        },
      },
    },
  };
}
