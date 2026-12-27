// Separate private entry point. Never bind a sender, mailbox or legacy API here.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { listQueuedMessages } from "../storage/database";
import { parseBatchHours } from "../config";
import { z } from "zod";
import { timingSafeEqualText } from "../util/crypto";
import { readBoundedJson } from "../util/http";
import { batchSchedule, localBatchSlot } from "../util/dates";
import type { MessageSource } from "../types";
import { radarAccess, verifyRadar, type RadarBindings } from "./client";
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
export interface VerificationEnv extends RadarBindings {
  ADMIN_TOKEN: string;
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

async function heldCandidates(env: VerificationEnv) {
  const backlog = await env.DB.prepare(
    "SELECT id,source,classification_json FROM messages WHERE status IN ('pending_notion','notion_review')",
  ).all<Held>();
  return backlog.results.map((r) => ({
    entity: r.id,
    source: r.source,
    classification: JSON.parse(r.classification_json),
  }));
}

// Recheck the imported baselines and pending classifications at the scheduled
// date. The live queue is counted, never claimed or reclassified here.
export async function checkSlot(env: VerificationEnv, now: Date) {
  const day = localBatchSlot(now, env.TIMEZONE).dateLabel;
  const access = radarAccess(env);
  const pins = await env.DB.prepare(
    "SELECT record_id,record_version,baseline_hash FROM opportunity_destinations WHERE provider='flowplan' AND management='review' AND database_id=?",
  ).bind(access.database).all<{ record_id: string; record_version: number; baseline_hash: string }>();
  if (!pins.results.length) throw Error("flowplan_review_missing");
  const queued = await listQueuedMessages(env.DB, false);
  const held = await heldCandidates(env);
  const { records, review } = await verifyRadar(access, day, [], undefined, held, pins.results);
  const count = (action: string) => review.filter((r) => r.action === action).length;
  return {
    day, records, pinned: pins.results.length, queued: queued.length, held: held.length,
    review: count("review"), skipped: count("skip"), unchanged: count("unchanged"),
    proposed: count("create") + count("update"),
  };
}

export async function verifyHistory(env: VerificationEnv, now: Date, input: unknown) {
  const ledger = evidence.parse(input);
  const published = await env.DB.prepare(
    "SELECT o.automation_key,o.notion_page_id,o.managed_markdown,o.body_management,m.source,m.classification_json FROM opportunities o LEFT JOIN messages m ON m.id=o.latest_message_id WHERE o.notion_page_id IS NOT NULL",
  ).all<Publication>();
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
  const { records, decisions, review } = await verifyRadar(
    radarAccess(env),
    localBatchSlot(now, env.TIMEZONE).dateLabel,
    items,
    approved,
    await heldCandidates(env),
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

type ScheduledEnv = VerificationEnv & {
  REHEARSAL: Workflow<{ scheduledFor: string }>;
  BATCH_HOURS: string;
};

function schedule(now: Date, env: ScheduledEnv) {
  return batchSchedule(now, env.TIMEZONE, parseBatchHours(env.BATCH_HOURS));
}

async function dispatch(now: Date, env: ScheduledEnv) {
  const slot = schedule(now, env);
  if (!slot) return { state: "skipped" };
  try {
    await env.REHEARSAL.create(slot);
    return { state: "started", id: slot.id };
  } catch {
    // A concurrent delivery of this tick may have won. Require proof of the instance.
    const status = await (await env.REHEARSAL.get(slot.id)).status();
    if (status.status === "unknown") throw Error("rehearsal_unavailable");
    return { state: status.status, id: slot.id };
  }
}

export class ScheduledRehearsal extends WorkflowEntrypoint<ScheduledEnv, { scheduledFor: string }> {
  override async run(event: WorkflowEvent<{ scheduledFor: string }>, step: WorkflowStep) {
    const now = new Date(event.payload.scheduledFor);
    if (schedule(now, this.env)?.id !== event.instanceId) throw Error("invalid_schedule");
    return step.do("Verify Flowplan", { retries: { limit: 1, delay: "30 seconds" }, timeout: "30 minutes" },
      async () => {
        try {
          return await checkSlot(this.env, now);
        } catch {
          throw Error("flowplan_rehearsal_failed");
        }
      });
  }
}

export default {
  async scheduled(controller: ScheduledController, env: ScheduledEnv) {
    await dispatch(new Date(controller.scheduledTime), env);
  },
  async fetch(req: Request, env: VerificationEnv) {
    const u = new URL(req.url);
    if (
      req.method !== "POST" ||
      (u.pathname !== "/verify" && u.pathname !== "/rehearse") ||
      u.search ||
      !env.ADMIN_TOKEN ||
      !(await timingSafeEqualText(req.headers.get("authorization") ?? "", "Bearer " + env.ADMIN_TOKEN))
    )
      return new Response(null, { status: 403 });
    try {
      if (u.pathname === "/rehearse") {
        const { instant } = z.strictObject({ instant: z.iso.datetime() }).parse(await readBoundedJson(req, 512));
        if (!("REHEARSAL" in env)) return new Response(null, { status: 503 });
        return Response.json(await dispatch(new Date(instant), env as ScheduledEnv), {
          headers: { "Cache-Control": "private, no-store" },
        });
      }
      return Response.json(await verifyHistory(env, new Date(), await readBoundedJson(req, 16_000_000)), {
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
