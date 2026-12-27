import { expect, it, vi, afterEach } from "vitest";
import { planFlowplan, baselineOf, type Candidate, type PreviewRow } from "../src/flowplan/preview";
import { classification } from "./support/fixtures";
import { createTestDatabase } from "./support/d1";

afterEach(() => vi.unstubAllGlobals());
const schema = { id: crypto.randomUUID(), version: 4 };
const fresh: Candidate = { entity: "entity-1", source: "hey", classification: classification() };
const other: PreviewRow = {
  id: crypto.randomUUID(),
  version: 1,
  name: "Another event",
  websites: [],
  websiteReview: false,
  source: null,
  dueDate: null,
  application: { start: null, end: null },
  automationKey: null,
  body: { markdown: "", complete: true },
  type: null,
  tags: [],
};
const plan = (records: PreviewRow[]) => planFlowplan({ records, schema }, schema, "2026-09-10", 0.82);
async function created() {
  const [first] = await plan([other])([fresh]);
  if (first?.action !== "create") throw Error("missing creation proposal");
  const { markdown, ...fields } = first.values;
  return {
    ...fields,
    id: crypto.randomUUID(),
    version: 1,
    body: { markdown, complete: true },
    websiteReview: false,
  };
}
it("cleans saved titles before matching and proposing a new record", async () => {
  const row = await created();
  const item = { ...fresh, classification: classification({ title: "Just Announced: " + row.name }) };
  expect((await plan([other])([item]))[0]).toMatchObject({
    action: "create", values: { name: row.name, automationKey: row.automationKey }
  });
  expect((await plan([row])([item]))[0]).toMatchObject({ action: "unchanged" });
  expect((await plan([{ ...other, name: row.name }])([item]))[0]).toMatchObject({ action: "review" });
});

it("replays a lost response as one record, never a second create", async () => {
  const fetch = vi.fn(() => {
    throw Error("Network disabled");
  });
  vi.stubGlobal("fetch", fetch);
  const row = await created();
  expect(row.application).toEqual({ start: "2026-09-01", end: "2026-10-01" });
  expect((await plan([row])([fresh]))[0]?.action).toBe("unchanged");
  expect(fetch).not.toHaveBeenCalled();
  for (const candidate of [
    fresh,
    { ...fresh, entity: "repeat" },
    {
      ...fresh,
      entity: "alias",
      classification: classification({ primaryUrl: "https://example.org/alternate" }),
    },
  ])
    await expect(plan([other])([fresh, candidate])).rejects.toThrow("ambiguous_batch");
});
it("requires a verified version and body and preserves private or edited material", async () => {
  const row = await created();
  const destination = {
    rowId: row.id,
    mode: "managed" as const,
    baseline: await baselineOf(row),
    version: row.version,
  };
  const change = {
    ...fresh,
    destination,
    classification: classification({ bodyMarkdown: "Updated support" }),
  };
  const [update] = await plan([row])([change]);
  expect(update).toMatchObject({ action: "update", rowId: row.id, expectedVersion: 1 });
  if (update?.action === "update") expect(Object.keys(update.values)).toEqual(["markdown"]);
  for (const variant of [
    { version: 2 },
    { body: { markdown: "Edited", complete: true } },
    { body: { ...row.body, complete: false } },
  ])
    expect((await plan([{ ...row, ...variant }])([change]))[0]?.action).toBe("review");
  for (const variant of [{ baseline: undefined }, { mode: "manual" as const }, { rowId: null }]) {
    const [result] = await plan([row])([{ ...change, destination: { ...destination, ...variant } }]);
    expect(result?.action).toBe("review");
    expect(result).not.toHaveProperty("values");
  }
});
it("never transfers ownership from the old provider, a title or an imported key", async () => {
  const row = await created();
  const migrated = { ...row, body: { markdown: "Reformatted", complete: true } };
  const proof = {
    snapshotHash: await baselineOf(migrated),
    capturedMarkdown: row.body.markdown,
    lastManagedMarkdown: row.body.markdown,
  };
  const destination = { rowId: row.id, mode: "review" as const, imported: proof };
  expect((await plan([migrated])([{ ...fresh, destination }]))[0]).toMatchObject({
    action: "unchanged",
    reason: "verified_import",
  });
  expect((await plan([{ ...migrated, version: 2 }])([{ ...fresh, destination }]))[0]?.action).toBe("review");
  expect((await plan([migrated])([fresh]))[0]?.action).toBe("review");
  expect((await plan([{ ...row, name: "Unrelated" }])([fresh]))[0]?.action).toBe("review");
  const second = { ...row, id: crypto.randomUUID() };
  expect((await plan([row, second])([fresh]))[0]).toMatchObject({ reason: "duplicate_key" });
  expect((await plan([row, { ...second, automationKey: null }])([fresh]))[0]).toMatchObject({
    reason: "possible_manual",
  });
});
it("applies the existing classification rules and refuses schema drift and incomplete inventories", async () => {
  const changes = [
    { isLoanOffer: true },
    { confidence: 0.5 },
    { dueDate: "2026-09-01" },
    { primaryUrl: null },
    { explicitlyExcludedStates: ["New Mexico", "Illinois", "Pennsylvania"], eligibleStates: [] },
    { decision: "digest" },
  ];
  for (const change of changes)
    expect(
      (await plan([other])([{ ...fresh, classification: { ...classification(), ...change } }]))[0]?.action,
    ).toBe("skip");
  expect(() =>
    planFlowplan({ schema, records: [other] }, { ...schema, version: 1 }, "2026-09-10", 0.82),
  ).toThrow("schema_changed");
  expect(() => plan([])).toThrow();
  expect(() => plan([other, other])).toThrow("duplicate_row");
});
it("isolates destination ownership without changing legacy records or receipts", () => {
  const db = createTestDatabase();
  try {
    const insert = db.sqlite.prepare(
      "INSERT INTO opportunity_destinations(provider,entity_id,database_id,record_id,management) VALUES(?,?,?,?,?)",
    );
    insert.run("notion", "e", "db", "id", "manual");
    insert.run("flowplan", "e", "db", "id", "review");
    expect(() => insert.run("flowplan", "e2", "db", "id", "review")).toThrow();
    expect(() => insert.run("flowplan", "e2", "db", "id2", "managed")).toThrow();
    for (const table of ["opportunities", "messages", "digest_items"])
      expect(db.sqlite.prepare("SELECT COUNT(*) n FROM " + table).get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it("retains a deadline without generating an orphaned end date, and protects different end dates", async () => {
  const source = classification({ applicationOpenStart: null });
  const [created] = await plan([other])([{ ...fresh, classification: source }]);
  expect(created).toMatchObject({
    action: "create",
    values: { dueDate: source.dueDate, application: { start: null, end: null } },
  });
  expect(source.applicationOpenEnd).toBe("2026-10-01");
  const conflict = { ...source, applicationOpenEnd: "2026-10-03" };
  expect((await plan([other])([{ ...fresh, classification: conflict }]))[0]).toMatchObject({
    action: "review",
    reason: "invalid_range",
  });
});

it("accepts import escaping and literal autolinks only for unchanged baselines", async () => {
  const source = classification({ bodyMarkdown: "Apply for $25 at https://example.org/help" });
  const item = { ...fresh, classification: source };
  const [proposal] = await plan([other])([item]);
  if (proposal?.action !== "create") throw Error("fixture");
  const { markdown, ...fields } = proposal.values;
  const row = { ...other, ...fields, body: { markdown: "Rendered", complete: true } };
  const captured = markdown
    .replace("$25", "\\$25")
    .replace("https://example.org/help", "[https://example.org/help](https://example.org/help)");
  const check = async (capturedMarkdown: string) => {
    const imported = { lastManagedMarkdown: markdown, capturedMarkdown, snapshotHash: await baselineOf(row) };
    return (await plan([row])([{ ...item, destination: { rowId: row.id, mode: "review", imported } }]))[0];
  };
  expect(await check(captured)).toMatchObject({ action: "unchanged", reason: "verified_import" });
  expect(
    await check(captured.replace("](https://example.org/help", "](https://other.example/help")),
  ).toMatchObject({ action: "review" });
  expect(await check(captured.replace("25", "26"))).toMatchObject({ action: "review" });
});

it("pins private decisions to the exact source, reason, destination and row without granting writes", async () => {
  const row = await created();
  const item = {
    ...fresh,
    destination: { rowId: row.id, mode: "review" as const },
    classification: classification({ bodyMarkdown: "Changed source" }),
  };
  const [pending] = await plan([row])([item]);
  if (pending?.action !== "review" || !pending.reviewKey) throw Error("missing evidence");
  const approved = new Map([[item.entity, pending.reviewKey]]);
  expect((await plan([other])([fresh], approved))[0]).toMatchObject({
    action: "review",
    reason: "review_changed",
  });
  expect((await plan([row])([item], approved))[0]).toMatchObject({
    action: "unchanged",
    reason: "preserve_reviewed",
  });
  for (const edited of [
    { ...row, version: 2 },
    { ...row, body: { ...row.body, markdown: "Manual" } },
  ])
    expect((await plan([edited])([item], approved))[0]?.action).toBe("review");
  expect((await plan([row])([{ ...item, source: "zoho" }], approved))[0]?.action).toBe("review");
  const missed = { ...item, destination: { ...item.destination, rowId: null } };
  const [missing] = await plan([other])([missed], approved);
  if (missing?.action !== "review" || !missing.reviewKey) throw Error("unmapped evidence");
  expect((await plan([other])([missed], new Map([[item.entity, missing.reviewKey]])))[0]).toMatchObject({
    action: "skip",
    reason: "excluded_history",
  });
});

const options = { source: ["HEY"], type: ["Grant"], tags: ["Film"] };

it("keeps a scoped writer separate from read-only verification and refuses caller-supplied ownership", async () => {
  const { publishFlowplan, verifyRadar } = await import("../src/flowplan/client");
  const { sha256Hex } = await import("../src/util/crypto");
  const day = "2026-09-10";
  const database = createTestDatabase();
  const access = {
    DB: database.db,
    token: "fpo_" + "a".repeat(40),
    service: "0".repeat(64),
    database: schema.id,
    version: 4,
    threshold: 0.82,
    publish: true as const,
  };
  const current = await created();
  const entity = await sha256Hex(fresh.entity);
  const server = { schema, options, records: [other], revision: "1".repeat(64), managed: [] as unknown[] };
  const posts: Record<string, unknown>[] = [];
  const http = vi.fn(async (url: string, options: RequestInit) => {
    expect(url).toBe("https://flowplan.dustwave.xyz/api/opportunities/radar");
    expect(options.redirect).toBe("manual");
    if (options.method === "GET") return Response.json(server);
    posts.push(JSON.parse(String(options.body)));
    return Response.json({ rowId: current.id, replayed: false });
  });
  vi.stubGlobal("fetch", http);
  const preview = await verifyRadar(access, day, [fresh], undefined, [fresh]);
  expect(preview.decisions[0]?.action).toBe("create");
  expect(preview.review[0]).toMatchObject({ action: "create", reason: "held" });
  expect(await publishFlowplan(access, day, { ...fresh, source: "humanities" })).toMatchObject({
    action: "review",
    reason: "unknown_option",
  });
  expect(posts).toHaveLength(0);
  await expect(
    verifyRadar(access, day, [{ ...fresh, destination: { mode: "managed", rowId: current.id } }]),
  ).rejects.toThrow("untrusted_baseline");
  await expect(publishFlowplan(access, day, { ...fresh, previousKey: "legacy" })).rejects.toThrow("blocked");
  expect(await publishFlowplan(access, day, fresh)).toEqual({
    action: "create",
    rowId: current.id,
    replayed: false,
  });
  expect(posts[0]).toMatchObject({
    entity,
    action: "create",
    revision: server.revision,
    database: schema.id,
    schemaVersion: 4,
  });
  const receipt = {
    entity,
    rowId: current.id,
    current: true,
    automationKey: current.automationKey,
    markdownHash: await sha256Hex(current.body.markdown),
  };
  server.records.push({ ...current, body: { complete: true, markdown: "Formatted by editor" } });
  server.managed.push(receipt);
  expect((await publishFlowplan(access, day, fresh))?.action).toBe("unchanged");
  const changed = { ...fresh, classification: classification({ dueDate: "2026-10-03" }) };
  expect((await publishFlowplan(access, day, changed))?.action).toBe("update");
  expect(posts[1]).toMatchObject({
    action: "update",
    expectedVersion: 1,
    rowId: current.id,
    values: { dueDate: "2026-10-03" },
  });
  http.mockResolvedValueOnce(new Response(null, { status: 409 }));
  await expect(publishFlowplan(access, day, changed)).rejects.toThrow("flowplan_replan");
  receipt.current = false;
  expect((await publishFlowplan(access, day, changed))?.action).toBe("review");
  server.records.pop();
  expect((await publishFlowplan(access, day, fresh))?.action).toBe("review");
  server.managed.push(receipt);
  await expect(verifyRadar(access, day, [fresh])).rejects.toThrow("ambiguous_ownership");
  expect(posts).toHaveLength(2);
  database.close();
});

it("reads saved D1 publications and the review queue without promoting either into a new call", async () => {
  const { default: worker } = await import("../src/flowplan/verify");
  const entity = crypto.randomUUID().replaceAll("-", "");
  const sql = vi.fn((query: string) => {
    expect(query).toMatch(/^SELECT /);
    if (query.startsWith("SELECT 1 FROM opportunities"))
      return { bind: () => ({ first: async () => ({ found: 1 }) }) };
    const row = { classification_json: JSON.stringify(fresh.classification), source: "hey" };
    return {
      all: async () => ({
        results: query.includes("LEFT JOIN")
          ? [
              {
                ...row,
                notion_page_id: entity,
                body_management: "managed",
                automation_key: (await created()).automationKey,
              },
            ]
          : [{ ...row, id: "hold" }],
      }),
    };
  });
  const env = {
    DB: { prepare: sql },
    ADMIN_TOKEN: "private",
    FLOWPLAN_TOKEN: "fpo_" + "b".repeat(40),
    FLOWPLAN_SERVICE: "b".repeat(64),
    FLOWPLAN_DATABASE: schema.id,
    FLOWPLAN_VERSION: "4",
    TIMEZONE: "America/Denver",
    AI_CONFIDENCE_THRESHOLD: "0.82",
  } as unknown as import("../src/flowplan/verify").VerificationEnv;
  const run = (token: string) =>
    worker.fetch(
      new Request("https://example.org/verify", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: "{}",
      }),
      env,
    );
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-09-10T15:00Z"));
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.method).toBe("GET");
      return Response.json({ schema, options, records: [other], revision: "2".repeat(64), managed: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    expect((await run("wrong")).status).toBe(403);
    expect(sql).not.toHaveBeenCalled();
    const result = await run("private");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      records: 1,
      decisions: [{ entity, action: "review", reason: "missing_mapping" }],
      review: [{ entity: "hold", action: "review", reason: "previous_publication" }],
    });
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("runs both Denver slots read-only, checks imported pins and never consumes a queue entry", async () => {
  const { default: worker, ScheduledRehearsal, checkSlot } = await import("../src/flowplan/verify");
  const database = createTestDatabase();
  const create = vi.fn(async () => ({}));
  const env = {
    DB: database.db, BATCH_HOURS: "7,19", TIMEZONE: "America/Denver", ADMIN_TOKEN: "example",
    FLOWPLAN_DATABASE: schema.id, FLOWPLAN_VERSION: "4", AI_CONFIDENCE_THRESHOLD: "0.82",
    FLOWPLAN_TOKEN: "fpo_" + "a".repeat(40), FLOWPLAN_SERVICE: "b".repeat(64),
    REHEARSAL: { create },
  } as unknown as Parameters<typeof worker.scheduled>[1];
  try {
    const at = new Date("2026-09-10T13:00:00Z");
    const tick = (instant: string) => worker.fetch(new Request("https://example.org/rehearse", {
      method: "POST", headers: { Authorization: "Bearer example" }, body: JSON.stringify({ instant })
    }), env);
    expect(await (await tick("2026-09-10T14:00:00Z")).json()).toEqual({ state: "skipped" });
    expect(create).not.toHaveBeenCalled();
    expect(await (await tick(at.toISOString())).json()).toEqual({ state: "started", id: "batch-2026-09-10-07" });
    await worker.scheduled({ scheduledTime: Date.parse("2026-12-28T02:00:00Z") } as ScheduledController, env);
    expect(create).toHaveBeenLastCalledWith({ id: "batch-2026-12-27-19", params: {
      scheduledFor: "2026-12-28T02:00:00.000Z", trigger: "cron"
    } });
    const server = { schema, records: [other], managed: [], options, revision: "a".repeat(64) };
    const http = vi.fn(async () => Response.json(server));
    vi.stubGlobal("fetch", http);
    await expect(checkSlot(env, at)).rejects.toThrow("review_missing");
    database.sqlite.prepare("INSERT INTO opportunity_destinations(provider,entity_id,database_id,record_id,management,record_version,baseline_hash) VALUES('flowplan','x',?,?,'review',1,?)")
      .run(schema.id, other.id, await baselineOf(other));
    database.sqlite.prepare("INSERT INTO messages(id,source,external_id,mailbox,received_at,raw_r2_key,status,classification_json) VALUES('m','hey','m','inbox','2026-09-09','file','notion_review',?)")
      .run(JSON.stringify(fresh.classification));
    const flow = new ScheduledRehearsal({} as ExecutionContext, env);
    const report = await flow.run({ instanceId: "batch-2026-09-10-07", payload: { scheduledFor: at.toISOString() } } as never,
      { do: (_: string, __: unknown, fn: () => unknown) => fn() } as never);
    expect(report).toMatchObject({ queued: 0, held: 1, records: 1, pinned: 1, proposed: 1 });
    expect(http).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/radar"),expect.objectContaining({ method: "GET" }));
    expect(database.sqlite.prepare("SELECT status FROM messages").get()).toEqual({ status: "notion_review" });
    server.records = [{ ...other, version: 2 }];
    await expect(checkSlot(env, at)).rejects.toThrow("review_changed");
  } finally {
    database.close();
  }
});
