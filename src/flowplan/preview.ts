// Pure write proposals. No Worker Env, API client, D1 writes, mail or trash.
import { z } from "zod";
import { enforceClassificationPolicy } from "../ai/classify";
import { classificationSchema, sourceSchema, type MessageSource } from "../types";
import {
  buildOpportunityMarkdown,
  opportunityAutomationKey,
  opportunityTitlesLikelySame,
  sourceName,
  websiteVariants,
  normalizeMarkdownForComparison,
} from "../opportunity";
import { sha256Hex } from "../util/crypto";

const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]).nullable();
export const rowSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  name: z.string().nullable(),
  websites: z.array(z.string()),
  websiteReview: z.boolean(),
  automationKey: z.string().nullable(),
  type: z.string().nullable(),
  tags: z.array(z.string()),
  source: z.string().nullable(),
  dueDate: date,
  application: z.object({ start: date, end: date }),
  body: z.object({ markdown: z.string(), complete: z.boolean() }),
});
export type PreviewRow = z.infer<typeof rowSchema>;
// Only an independently verified Flowplan baseline may establish ownership.
// A legacy publication without a ledger row must never look like a fresh call.
export interface Destination {
  rowId: string | null;
  mode: "managed" | "manual" | "review";
  version?: number;
  baseline?: string;
  submittedMarkdownHash?: string;
  // May suppress a redundant proposal, never grant write permission.
  imported?: { snapshotHash: string; capturedMarkdown: string; lastManagedMarkdown: string };
}
export interface Candidate {
  entity: string;
  source: MessageSource;
  classification: unknown;
  previousKey?: string;
  destination?: Destination;
}
interface Snapshot {
  schema: { id: string; version: number };
  records: unknown;
}
interface Proposal {
  name: string;
  websites: string[];
  dueDate: string | null;
  application: { start: string | null; end: string | null };
  type: string | null;
  tags: string[];
  source: string;
  automationKey: string;
  markdown: string;
}
type Decision =
  | { action: "skip" | "review" | "unchanged"; reason: string; rowId?: string; reviewKey?: string }
  | { action: "create"; values: Proposal }
  | { action: "update"; rowId: string; expectedVersion: number; values: Partial<Proposal> };

export async function baselineOf(row: PreviewRow) {
  return sha256Hex(JSON.stringify(rowSchema.parse(row)));
}
const review = (reason: string, rowId?: string): Decision => ({ action: "review", reason, rowId });
function publicUrl(value: string) {
  const url = URL.parse(value);
  if (!url) return false;
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}
// Only for proving a no-op against an independently pinned import. The
// capture escapes Markdown punctuation and wraps bare URLs as autolinks.
// Never normalize an edit baseline or drop changed link destinations.
function importText(markdown: string) {
  return normalizeMarkdownForComparison(markdown)
    .replace(/\\([@:$*_.!\[\]()\-#+])/g, "$1")
    .replace(/\[([^\[\]\n]+)\]\(<?(https?:\/\/[^>\s)]+)>?\)/g, (_, label, href) =>
      label === href ? href : "[" + label + "](" + href + ")",
    );
}

function changes(row: PreviewRow, proposal: Proposal) {
  const current = { ...row, markdown: row.body.markdown };
  return Object.fromEntries(
    (Object.keys(proposal) as (keyof Proposal)[])
      .filter((key) => JSON.stringify(current[key]) !== JSON.stringify(proposal[key]))
      .map((key) => [key, proposal[key]]),
  );
}

// Call once per pinned, fully paginated snapshot, with the same Denver day
// and confidence floor as the batch. An empty or drifting export cannot
// prove absence, so it cannot authorize a proposed creation.
export function planFlowplan(snapshot: Snapshot, expected: Snapshot["schema"], day: string, threshold: number) {
  if (
    !expected.id ||
    snapshot.schema.id !== expected.id ||
    snapshot.schema.version !== expected.version ||
    !Number.isSafeInteger(expected.version) ||
    expected.version < 1
  )
    throw Error("flowplan_schema_changed");
  z.iso.date().parse(day);
  z.number().min(0).max(1).parse(threshold);
  const rows = z.array(rowSchema).min(1).max(10000).parse(snapshot.records);
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (byId.size !== rows.length) throw Error("flowplan_duplicate_row");
  const index = rows.map((row) => ({ row, sites: new Set(row.websites.flatMap(websiteVariants)) }));

  async function decide(item: Candidate): Promise<Decision> {
    const { destination } = item;
    const parsed = classificationSchema.safeParse(item.classification);
    if (!item.entity.trim() || !parsed.success || !sourceSchema.safeParse(item.source).success)
      return review("invalid_input");
    if ((item.classification as { isLoanOffer?: boolean }).isLoanOffer === true)
      return { action: "skip", reason: "loan" };
    const value = enforceClassificationPolicy(parsed.data, threshold, undefined, [], day);
    if (value.decision !== "notion") return { action: "skip", reason: value.decision };
    if (
      !value.primaryUrl ||
      !publicUrl(value.primaryUrl) ||
      (value.applicationUrl && !publicUrl(value.applicationUrl))
    )
      return review("unsafe_link");
    // Many feeds repeat the deadline as the end of an otherwise empty
    // window. Do not invent an opening date or store a dangling range.
    if (!value.applicationOpenStart && value.applicationOpenEnd === value.dueDate) value.applicationOpenEnd = null;
    if (
      value.applicationOpenEnd &&
      (!value.applicationOpenStart || value.applicationOpenEnd < value.applicationOpenStart)
    )
      return review("invalid_range");
    const key = await opportunityAutomationKey(value);
    const mapped = destination?.rowId ? byId.get(destination.rowId) : undefined;
    const sameKey = rows.filter((r) => r.automationKey === key);
    if (
      sameKey.length > 1 ||
      (mapped?.automationKey && rows.some((r) => r.id !== mapped.id && r.automationKey === mapped.automationKey))
    )
      return review("duplicate_key", mapped?.id);
    if (destination && !mapped) return review("missing_mapping");
    if (destination?.mode === "manual") return review("preserve_manual", mapped?.id);
    if (item.previousKey && item.previousKey !== key) return review("identity_changed", mapped?.id);
    const sites = websiteVariants(value.primaryUrl);
    const sameSite = (r: (typeof index)[number]) => sites.some((site) => r.sites.has(site));
    const sameTitle = (r: PreviewRow) => r.name?.trim().toLowerCase() === value.title.trim().toLowerCase();
    const exact = mapped ?? sameKey[0];
    const similar = index.filter(
      (r) =>
        r.row.id !== exact?.id &&
        (sameSite(r) ||
          sameTitle(r.row) ||
          (!mapped && opportunityTitlesLikelySame(r.row.name ?? "", value.title))),
    );
    if (similar.length)
      return review(similar.some((r) => !r.row.automationKey) ? "possible_manual" : "multiple_matches", exact?.id);
    const values: Proposal = {
      name: value.title,
      websites: [value.primaryUrl],
      source: sourceName(item.source),
      type: value.type,
      tags: value.tags,
      automationKey: key,
      dueDate: value.dueDate,
      application: { start: value.applicationOpenStart, end: value.applicationOpenEnd },
      markdown: buildOpportunityMarkdown(value),
    };
    if (!exact) return { action: "create", values };
    if (
      exact.automationKey !== key ||
      exact.websiteReview ||
      exact.websites.length !== 1 ||
      !websiteVariants(exact.websites[0]!).some((site) => sites.includes(site)) ||
      !(sameTitle(exact) || opportunityTitlesLikelySame(exact.name ?? "", value.title))
    )
      return review("identity_conflict", exact.id);
    if (!exact.body.complete) return review("partial_body", exact.id);
    const patch = changes(exact, values);
    // An editor round trip can reformat Markdown. Trust a submitted-body
    // receipt only while both the saved version and projection still match.
    if (patch.markdown && destination?.mode === "managed" && destination.version === exact.version &&
        destination.submittedMarkdownHash === await sha256Hex(values.markdown.trim()) &&
        destination.baseline === await baselineOf(exact)) delete patch.markdown;
    if (!Object.keys(patch).length) return { action: "unchanged", reason: "already_present", rowId: exact.id };
    const proof = destination?.imported;
    if (
      proof &&
      Object.keys(patch).length === 1 &&
      patch.markdown &&
      proof.snapshotHash === (await baselineOf(exact)) &&
      importText(proof.lastManagedMarkdown) === importText(proof.capturedMarkdown) &&
      normalizeMarkdownForComparison(proof.lastManagedMarkdown) === normalizeMarkdownForComparison(values.markdown)
    )
      return { action: "unchanged", reason: "verified_import", rowId: exact.id };
    if (destination?.mode !== "managed" || !destination.baseline || !destination.version)
      return review("no_verified_baseline", exact.id);
    if (destination.version !== exact.version || (await baselineOf(exact)) !== destination.baseline)
      return review("concurrent_or_manual_edit", exact.id);
    return { action: "update", rowId: exact.id, expectedVersion: exact.version, values: patch };
  }

  // Private decisions can only preserve the particular reviewed row or
  // omit a known historical publication. They can never authorize a write.
  async function reviewed(item: Candidate, decision: Decision, accepted?: string): Promise<Decision> {
    if (accepted && (decision.action === "create" || decision.action === "update"))
      return review("review_changed", item.destination?.rowId ?? undefined);
    if (decision.action !== "review" || !item.destination || decision.reason === "invalid_input") return decision;
    const target = item.destination.rowId;
    const row = target && byId.get(target);
    const reviewKey = await sha256Hex(JSON.stringify([expected, item, decision.reason, row]));
    if (reviewKey !== accepted) return { ...decision, reviewKey };
    if (row) return { action: "unchanged", reason: "preserve_reviewed", rowId: row.id };
    if (target === null && decision.reason === "missing_mapping")
      return { action: "skip", reason: "excluded_history" };
    return decision;
  }

  return async (candidates: Candidate[], accepted?: ReadonlyMap<string, string>) => {
    const proposals = [];
    const seen = new Set<string>();
    const writes = new Set<string>();
    const creates: Proposal[] = [];
    for (const candidate of candidates) {
      const result = await reviewed(candidate, await decide(candidate), accepted?.get(candidate.entity));
      const unique =
        result.action === "create"
          ? result.values.automationKey
          : result.action === "update"
            ? result.rowId
            : undefined;
      if (seen.has(candidate.entity) || (unique && writes.has(unique))) throw Error("flowplan_ambiguous_batch");
      if (result.action === "create") {
        const { values } = result;
        const sites = new Set(websiteVariants(values.websites[0]!));
        if (
          creates.some(
            (p) =>
              websiteVariants(p.websites[0]!).some((site) => sites.has(site)) ||
              p.name.trim().toLowerCase() === values.name.trim().toLowerCase() ||
              opportunityTitlesLikelySame(p.name, values.name),
          )
        )
          throw Error("flowplan_ambiguous_batch");
        creates.push(values);
      }
      seen.add(candidate.entity);
      if (unique) writes.add(unique);
      proposals.push({ entity: candidate.entity, ...result });
    }
    return proposals;
  };
}
