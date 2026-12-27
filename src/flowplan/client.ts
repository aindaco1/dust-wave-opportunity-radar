import { z } from "zod";
import { sha256Hex } from "../util/crypto";
import { readBoundedJson } from "../util/http";
import { planFlowplan, baselineOf, rowSchema, type Candidate } from "./preview";

export interface RadarAccess {
  DB: D1Database;
  token: string;
  service: string;
  database: string;
  version: number;
  threshold: number;
}
export interface RadarBindings {
  DB: D1Database;
  FLOWPLAN_TOKEN: string;
  FLOWPLAN_SERVICE: string;
  FLOWPLAN_DATABASE: string;
  FLOWPLAN_VERSION: string;
  AI_CONFIDENCE_THRESHOLD: string;
}

export function radarAccess(env: RadarBindings): RadarAccess {
  return {
    DB: env.DB,
    token: env.FLOWPLAN_TOKEN,
    service: env.FLOWPLAN_SERVICE,
    database: z.uuid().parse(env.FLOWPLAN_DATABASE),
    version: z.coerce.number().int().positive().parse(env.FLOWPLAN_VERSION),
    threshold: z.coerce.number().positive().max(1).parse(env.AI_CONFIDENCE_THRESHOLD),
  };
}

const checksum = z.string().regex(/^[a-f0-9]{64}$/);
const inventory = z.object({
  schema: z.object({ id: z.uuid(), version: z.int().positive() }),
  revision: checksum,
  options: z.object({ source: z.array(z.string()), type: z.array(z.string()), tags: z.array(z.string()) }),
  records: z.array(rowSchema).min(1).max(10000),
  canPublish: z.boolean().optional(),
  managed: z.array(
    z.object({
      entity: checksum,
      rowId: z.uuid(),
      automationKey: checksum,
      current: z.boolean(),
      markdownHash: checksum,
    }),
  ),
});

async function request(access: RadarAccess, body?: unknown) {
  if (!/^fpo_[A-Za-z0-9_-]{40}$/.test(access.token) || !checksum.safeParse(access.service).success)
    throw Error("flowplan_credentials");
  const response = await fetch("https://flowplan.dustwave.xyz/api/opportunities/radar", {
    method: body ? "POST" : "GET",
    headers: {
      authorization: "Bearer " + access.token,
      "X-Flowplan-Service": access.service,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "omit",
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
    throw Error(response.status === 409 ? "flowplan_replan" : "flowplan_request_failed");
  return readBoundedJson(response, body ? 1024 : 16_000_000);
}

// Only Flowplan's own receipt for a still-identical row can grant ownership.
// An imported destination, a matching URL or a copied key never grants it.
async function prepare(access: RadarAccess, day: string) {
  const snapshot = inventory.parse(await request(access));
  const schema = { id: access.database, version: access.version };
  const plan = planFlowplan(snapshot, schema, day, access.threshold);
  const rows = new Map(snapshot.records.map((r) => [r.id, r]));
  const receipts = new Map(snapshot.managed.map((r) => [r.entity, r]));
  if (
    receipts.size !== snapshot.managed.length ||
    new Set(snapshot.managed.map((r) => r.rowId)).size !== receipts.size
  )
    throw Error("flowplan_ambiguous_ownership");
  async function resolve(candidate: Candidate): Promise<Candidate> {
    const receipt = receipts.get(await sha256Hex(candidate.entity));
    if (candidate.destination?.mode === "managed") throw Error("flowplan_untrusted_baseline");
    if (!receipt) return candidate;
    if (candidate.destination) throw Error("flowplan_conflicting_destination");
    const row = rows.get(receipt.rowId);
    if (!row || !receipt.current || row.automationKey !== receipt.automationKey)
      return { ...candidate, destination: { rowId: receipt.rowId, mode: "manual" } };
    return {
      ...candidate,
      previousKey: receipt.automationKey,
      destination: {
        rowId: row.id,
        version: row.version,
        mode: "managed",
        baseline: await baselineOf(row),
        submittedMarkdownHash: receipt.markdownHash,
      },
    };
  }
  return {
    rows,
    resolve,
    canPublish: snapshot.canPublish === true,
    revision: snapshot.revision,
    records: rows.size,
    evaluate: async (items: Candidate[], approved?: ReadonlyMap<string, string>) => {
      const results = await plan(await Promise.all(items.map(resolve)), approved);
      const { options } = snapshot;
      for (const [i, d] of results.entries()) {
        if (!("values" in d)) continue;
        const hold = (reason: string) => {
          results[i] = { entity: d.entity, action: "review", reason };
        };
        // A second message may describe a previously excluded publication.
        // Absence in Flowplan alone does not prove a new opportunity.
        if (
          d.action === "create" &&
          (await access.DB.prepare(
            "SELECT 1 FROM opportunities WHERE automation_key=? OR canonical_url=? OR lower(trim(title))=lower(trim(?)) LIMIT 1",
          )
            .bind(d.values.automationKey, d.values.websites[0], d.values.name)
            .first())
        ) {
          hold("previous_publication");
          continue;
        }
        const { source, type, tags } = d.values;
        if (
          (source && !options.source.includes(source)) ||
          (type && !options.type.includes(type)) ||
          tags?.some((tag) => !options.tags.includes(tag))
        )
          hold("unknown_option");
      }
      return results;
    },
  };
}

// No transport for proposals here. Human-review messages are checked
// individually since a backlog can include multiple reports of one call.
export async function verifyRadar(
  access: RadarAccess,
  day: string,
  items: Candidate[],
  approved?: ReadonlyMap<string, string>,
  held: Candidate[] = [],
  pins: { record_id: string; record_version: number; baseline_hash: string }[] = [],
) {
  const batch = await prepare(access, day);
  for (const pin of pins) {
    const row = batch.rows.get(pin.record_id);
    if (!row || row.version !== pin.record_version || (await baselineOf(row)) !== pin.baseline_hash)
      throw Error("flowplan_review_changed");
  }
  const decisions = await batch.evaluate(items, approved);
  const review = [];
  for (const item of held) {
    const [result] = await batch.evaluate([item]);
    review.push({
      entity: item.entity,
      action: result!.action,
      reason: "reason" in result! ? result!.reason : "held",
    });
  }
  return { records: batch.records, decisions, review };
}

// Call with a stable entity after policy and history resolution. Each
// mutation plans against a fresh snapshot. Neither endpoint can delete.
export async function publishFlowplan(access: RadarAccess & { publish: true }, day: string, item: Candidate) {
  if (access.publish !== true || item.destination || item.previousKey)
    throw Error("flowplan_publication_blocked");
  const batch = await prepare(access, day);
  const [decision] = await batch.evaluate([item]);
  if (!decision || !("values" in decision)) return decision;
  const input = {
    ...decision,
    entity: await sha256Hex(item.entity),
    database: access.database,
    schemaVersion: access.version,
    revision: batch.revision,
  };
  const receipt = z
    .strictObject({ rowId: z.uuid(), replayed: z.boolean() })
    .parse(await request(access, input));
  if (decision.action === "update" && receipt.rowId !== decision.rowId)
    throw Error("flowplan_receipt_mismatch");
  return { action: decision.action, ...receipt };
}

// A successful HTTP response alone does not establish write ownership.
// Re-read the server's receipt and record only the matching current projection.
export async function publishScheduled(access: RadarAccess & { publish: true }, day: string, item: Candidate) {
  const decision = await publishFlowplan(access, day, item);
  if (!decision || decision.action === "review") return "notion_review";
  if (decision.action === "skip") return "ignored";
  if (!decision.rowId) return "notion_review";
  const batch = await prepare(access, day);
  const { destination } = await batch.resolve(item);
  const row = batch.rows.get(decision.rowId);
  if (!row?.body.complete || destination?.mode !== "managed" || destination.rowId !== row.id ||
      !destination.baseline || row.automationKey !== item.entity) return "notion_review";
  const saved = await access.DB.prepare(
    `INSERT INTO opportunity_destinations
     (provider,entity_id,database_id,record_id,management,record_version,baseline_hash,managed_markdown)
     VALUES ('flowplan',?,?,?,'managed',?,?,?)
     ON CONFLICT(provider,entity_id) DO UPDATE SET record_version=excluded.record_version,
       baseline_hash=excluded.baseline_hash, managed_markdown=excluded.managed_markdown
     WHERE management='managed' AND database_id=excluded.database_id AND record_id=excluded.record_id
       AND record_version <= excluded.record_version`,
  ).bind(item.entity, access.database, row.id, row.version, destination.baseline, row.body.markdown).run();
  // The existing message enum calls a completed publication "notion". Its
  // actual provider and ID live exclusively in opportunity_destinations.
  return saved.meta.changes === 1 ? "notion" : "notion_review";
}

// Only an explicit provider switch can route new calls to Flowplan.
// Never drain the legacy retry queue or fall back on an error.
export function flowplanWriter(env: Env & Partial<RadarBindings> & { FLOWPLAN_PUBLISH?: string }) {
  const flag = String(env.FLOWPLAN_PUBLISH);
  if (env.FLOWPLAN_PUBLISH === undefined) return null;
  if (String(env.NOTION_ENABLED) !== "false") throw Error("conflicting_publishers");
  if (flag === "false") return null;
  const { FLOWPLAN_TOKEN, FLOWPLAN_SERVICE, FLOWPLAN_DATABASE, FLOWPLAN_VERSION } = env;
  if (flag !== "true" || !FLOWPLAN_TOKEN || !FLOWPLAN_SERVICE || !FLOWPLAN_DATABASE || !FLOWPLAN_VERSION)
    throw Error("flowplan_configuration");
  return { ...radarAccess({ DB: env.DB, AI_CONFIDENCE_THRESHOLD: env.AI_CONFIDENCE_THRESHOLD,
    FLOWPLAN_TOKEN, FLOWPLAN_SERVICE, FLOWPLAN_DATABASE, FLOWPLAN_VERSION }), publish: true as const };
}

export async function inspectFlowplan(access: RadarAccess, day: string) {
  const batch = await prepare(access, day);
  if (!batch.canPublish) throw Error("flowplan_publication_disabled");
  return { records: batch.records, canPublish: true };
}
