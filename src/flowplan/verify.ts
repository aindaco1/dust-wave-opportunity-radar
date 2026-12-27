// Separate private Worker. Read the existing publication history and held
// classifications only. No mailbox, publishing, digest or scheduler bindings.
import { z } from "zod";
import { timingSafeEqualText } from "../util/crypto";
import { readBoundedJson } from "../util/http";
import { localBatchSlot } from "../util/dates";
import type { MessageSource } from "../types";
import { verifyRadar } from "./client";
import type { Candidate } from "./preview";

const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const evidence = z.record(
  z.string().regex(/^[0-9a-f]{32}$/),
  z.strictObject({
    rowId: z.uuid().nullable(),
    reviewKey: checksum.optional(),
    imported: z.strictObject({ snapshotHash: checksum, capturedMarkdown: z.string() }).optional(),
  }),
);
export interface VerificationEnv {
  DB: D1Database;
  ADMIN_TOKEN: string;
  FLOWPLAN_TOKEN: string;
  FLOWPLAN_SERVICE: string;
  FLOWPLAN_DATABASE: string;
  FLOWPLAN_VERSION: string;
  AI_CONFIDENCE_THRESHOLD: string;
  TIMEZONE: string;
}

interface Publication {
  notion_page_id: string;
  automation_key: string;
  source: MessageSource;
  managed_markdown: string | null;
  classification_json: string;
  body_management: string;
}
type Held = Pick<Publication, "source" | "classification_json"> & { id: string };

export async function verifyHistory(env: VerificationEnv, now: Date, input: unknown) {
  const ledger = evidence.parse(input);
  const published = await env.DB.prepare(
    "SELECT o.automation_key,o.notion_page_id,o.managed_markdown,o.body_management,m.source,m.classification_json FROM opportunities o LEFT JOIN messages m ON m.id=o.latest_message_id WHERE o.notion_page_id IS NOT NULL",
  ).all<Publication>();
  const backlog = await env.DB.prepare(
    "SELECT id,source,classification_json FROM messages WHERE status IN ('pending_notion','notion_review')",
  ).all<Held>();
  const approved = new Map<string, string>();
  const items = published.results.map((r): Candidate => {
    const entity = r.notion_page_id.replaceAll("-", "").toLowerCase();
    const pin = ledger[entity];
    if (pin?.reviewKey) approved.set(entity, pin.reviewKey);
    const imported =
      pin?.imported && r.managed_markdown
        ? { ...pin.imported, lastManagedMarkdown: r.managed_markdown }
        : undefined;
    return {
      entity,
      source: r.source,
      previousKey: r.automation_key,
      classification: JSON.parse(r.classification_json),
      destination: {
        mode: r.body_management === "managed" ? "review" : "manual",
        rowId: pin?.rowId ?? null,
        imported,
      },
    };
  });
  if (!items.length || Object.keys(ledger).some((k) => !items.some((i) => i.entity === k)))
    throw Error("flowplan_history_mismatch");
  const held = backlog.results.map((r) => ({
    entity: r.id,
    source: r.source,
    classification: JSON.parse(r.classification_json),
  }));
  const { records, decisions, review } = await verifyRadar(
    {
      DB: env.DB,
      token: env.FLOWPLAN_TOKEN,
      service: env.FLOWPLAN_SERVICE,
      database: env.FLOWPLAN_DATABASE,
      version: Number(env.FLOWPLAN_VERSION),
      threshold: z.coerce.number().positive().max(1).parse(env.AI_CONFIDENCE_THRESHOLD),
    },
    localBatchSlot(now, env.TIMEZONE).dateLabel,
    items,
    approved,
    held,
  );
  // Never return editable values, body text, or mail. A held candidate
  // remains on hold even if its hypothetical action is a create.
  return {
    records,
    decisions: decisions.map((d) => ({
      entity: d.entity,
      action: d.action,
      reason: "reason" in d ? d.reason : undefined,
      rowId: "rowId" in d ? d.rowId : undefined,
    })),
    review,
  };
}

export default {
  async fetch(req: Request, env: VerificationEnv) {
    const u = new URL(req.url);
    if (
      req.method !== "POST" ||
      u.pathname !== "/verify" ||
      u.search ||
      !env.ADMIN_TOKEN ||
      !(await timingSafeEqualText(req.headers.get("authorization") ?? "", "Bearer " + env.ADMIN_TOKEN))
    )
      return new Response(null, { status: 403 });
    try {
      return Response.json(await verifyHistory(env, new Date(), await readBoundedJson(req, 16_000_000)), {
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
