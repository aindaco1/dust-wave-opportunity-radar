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
    { ...fresh, entity: "alias", classification: classification({ primaryUrl: "https://example.org/alternate" }) },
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
  const change = { ...fresh, destination, classification: classification({ bodyMarkdown: "Updated support" }) };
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
  expect(() => planFlowplan({ schema, records: [other] }, { ...schema, version: 1 }, "2026-09-10", 0.82)).toThrow(
    "schema_changed",
  );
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
