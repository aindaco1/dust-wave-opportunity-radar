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
