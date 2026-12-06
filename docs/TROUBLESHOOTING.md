# Troubleshooting

Start with the least invasive evidence:

1. `GET /health` for deployed flags and schedule values.
2. `GET /admin/integrations` for live Notion/Zoho/Creative West access.
3. `GET /admin/runs` for batch outcome counts and failure text.
4. Cloudflare structured logs for the run/message ID.
5. D1 metadata only when the first four do not explain the state.

Do not retrieve or print raw R2 MIME unless the investigation explicitly requires private content and the user has authorized that handling.

## Live Jev authentication fails

Use an account-owned inference token in `CLOUDFLARE_AI_API_TOKEN` with the matching
`CLOUDFLARE_ACCOUNT_ID`, as described in [Jev provisioning](JEV-EVALUATION.md#provisioning-and-rotation).
The personal Wrangler login can have working deployment permissions while
Workers AI requests return HTTP 401 / code 10000. Repeated login or inference
retries do not add the missing Workers AI Read and Edit permissions. The runner
requires explicit credentials and keeps authentication values out of diagnostics.
Do not broaden the production deployment token to repair development inference.

## Wrangler dependency PR fails CI

If `npm run typecheck` reports `Types at worker-configuration.d.ts are out of date`, the new Wrangler/workerd lock no longer matches the committed generated declarations. `npm ci` can also warn that the new workerd installer is not covered by `allowScripts`; installation can succeed while that required script remains blocked.

On the failing PR branch, use Node from `.nvmrc`, inspect the locked `node_modules/workerd` and `node_modules/esbuild` versions, and replace their old exact entries in `package.json`'s `allowScripts`. Then run:

```bash
npm ci
npm run cf-typegen
npm run check
```

Review and commit `worker-configuration.d.ts` and the exact installer allowance together. The toolchain regression test verifies the generated runtime version and installer allowance against the lockfile; the full gate also checks declaration freshness, coverage, local email ingestion, and dry bundling. Rerunning an unchanged dependency PR cannot repair these files. Keep the generated-type check enabled and the installer allowlist exact. See [Toolchain updates](CONTRIBUTING.md#toolchain-updates).

## Dependabot cannot apply a security update

Inspect the failed update's `security_update_not_possible` details and the root
manifest's `overrides`, then run `npm run security:audit`. Repeated retries cannot
repair an override that forces the vulnerable version. On October 4, 2026, six
failed updates were traced to `undici: 7.29.0`; the corrected compatible range
`^7.29.1` resolves to a tested, patched version in the lockfile. A separate
`fast-uri` advisory required a targeted lockfile refresh. See the full
[Actions review](ACTIONS-REVIEW-2026-10-04.md).

Update only the affected dependency constraints, refresh the lockfile, run
`npm ci`, and run the audit and full gate. For an incomplete audit, fix the
reported network/configuration condition; do not treat it as zero findings.
The audit includes development dependencies because Wrangler and the local
runtime are used during builds and deployment.

An older green run does not establish a current clean audit: new advisories can
affect an unchanged lockfile. On October 13, the full audit found seven affected
packages; four October 6 dependency PRs had passed their offline checks before
failing on three audit findings. The [October 13 repair](ACTIONS-REVIEW-2026-10-13.md)
records the compatible updates and the retained shared audit boundary.

## Schedule and run

### No batch at the expected time

- Confirm `/health.timezone` is `America/Denver` and `batchHours` is `[7,19]`.
- The cron runs hourly in UTC; local-slot code chooses the two Mountain-time ticks.
- Check Workflow instances and logs for `scheduled_tick_skipped` versus `batch_workflow_started`.
- Start one recovery batch with the manual GitHub Action or `POST /admin/run`. A manual run is forced and uses a unique ID.

### Run remains `running`

Inspect Cloudflare Workflow step status. Message claims become reclaimable after 15 minutes, but the durable Workflow may still be retrying an external step. Do not start repeated manual batches until the current execution state is understood.

### Empty digest

No email is expected when `digest_items` has no unsent rows. A successful run with `digestSent: false` is normal. Check notion/digest/ignored/failed counts before treating it as delivery failure.

## HEY

### New HEY messages are absent

- Confirm official forwarding still targets `hey@ingest.dustwave.xyz`.
- Check Cloudflare Email Routing for the `ingest.dustwave.xyz` subdomain; do not move the apex MX records away from Zoho.
- Look for `hey_email_ingested` or `hey_email_ingest_failed`.
- A message over 25 MiB is rejected at the email boundary.

For `hey_email_ingest_failed`, use the logged phase without retrieving the MIME:

- `r2_upload`: verify the incoming stream is passed through `FixedLengthStream(message.rawSize)` before `MAIL_BUCKET.put`; R2 rejects arbitrary streams whose length is unknown. A byte-count mismatch also fails here and removes any partial object.
- `d1_upsert`: the MIME reached R2 but the metadata row failed. Inspect D1 availability/schema and confirm the cleanup event did not fail.

Run `npx vitest run test/email-runtime.test.ts` before any production canary. This uses a real local Email Worker event and local bindings, and should create one queued D1 row plus an equal-sized R2 object without logging sender, subject, or body.

For a historical gap, use the HEY backfill workflow only after supplying a fresh temporary `HEY_COOKIES_JSON`; delete it after the import. Imports are idempotent by stable external ID. Compare the oldest imported timestamp and failed/missing-raw aggregates before and after the run. If only the newest 30 Paper Trail rows appear, verify the audited pagination patch applied and its regression test passed; HEY may emit folder-scoped `/paper_trail?page=...` cursors rather than root `/?page=...` cursors.

For one existing failed topic with expired raw data, prefer [guarded official-CLI recovery](HEY-CLI.md#scoped-historical-recovery). Preview first, authorize the source-only import explicitly, verify the same D1 identity and no-write repeat, and delete its temporary token. This path rejects new identities, edited older messages, retained-failed records, and missing attachments. If a failed run reports `writeAttempted: true`, inspect D1 before retrying; do not interpret a network error as proof the import did not happen. The legacy `HEY_BACKFILL_TARGETS_JSON` mechanism remains available but does not provide these stricter recovery checks.

## Zoho

### Folder not found

The configured names must resolve case-insensitively to all four folders: `Inbox`, `Dust Wave`, `Newsletter`, and `Notification`. `/admin/integrations` reports every missing name. Correct the Zoho folder or reviewed configuration; do not silently remove a folder to make the check green.

### OAuth refresh failed

Confirm the client/refresh token belong to the configured data center and include the minimum mail-read scopes. Replace the expired/revoked `ZOHO_REFRESH_TOKEN` with `wrangler secret put`, then use `/admin/integrations` before a batch.

### Messages fetched but not ingested

Inspect `sampleErrors` from `/admin/sync/zoho` and `zoho_message_ingest_failed` logs. The sync stores the original MIME when available and builds bounded fallback MIME from the content endpoint otherwise. A failed item moves the checkpoint back to the oldest failed receive time so a later sync retries it. For a size-cap failure, run **Inspect Zoho message sizes** with the numeric provider message ID and configured folder. Compare the content-free reported/body/attachment sizes before changing limits; never print original MIME or mail content. Declared or streamed originals over 25 MiB now recover only the bounded email body and increment `reviewRequired`. The next batch sends an explicit human-review item directing the operator to the complete message and attachments in Zoho; AI, enrichment, and Notion publication are skipped. The 20 MiB attachment limit remains unchanged. Verify `failed: 0`, a single terminal digest record, and its delivery. If list results no longer contain an accessible target, use **Recover one Zoho message** with its exact provider ID and original configured folder. The route verifies the actual provider identity/folder and leaves list checkpoints unchanged. Repeat it after processing to verify `ingested: false`. Do not change folder filters to force discovery: the October 20 `includearchive=true` probe returned empty listings for all configured folders and was rolled back. Empty or unavailable body recovery still fails and retries.

### Creative West sync fails or returns unexpected counts

Use `/admin/integrations` to confirm the public GraphQL query is reachable, then `/admin/sync/creative-west` to inspect only the requested `deadlineFrom`, `deadlineTo`, and counts. The window starts on the current `America/Denver` calendar date and ends 31 calendar days later. Expected filters are New Mexico, open status, artist or organization (including the portal's combined applicant values), and newest open date first. Do not log or paste listing descriptions while diagnosing. A malformed individual listing increments `failed`; an invalid page-level response fails the durable sync step so Workflow retry policy applies.

## Colossal

Check `colossalEnabled` and the Colossal result in `/admin/integrations`. Source-only sync reports `failed`, `deferred`, and `missingMonths`; these are distinct from message outcomes in the batch run. Parser/HTTP failures remain pending, caps resume from stored cursors, and a 304 must not suppress expired payload recovery. Unknown layouts are failures, not empty success. Source safety metadata persistence failure stops the batch before publication. Use the [Colossal runbook](COLOSSAL.md); never log article HTML or entry text.

## Hyperallergic

Check `hyperallergicEnabled` first: it should be true after the reviewed rollout. A deliberately disabled source reports `skipped`, not a broken connection. When enabled, use the same month/failure/deferred diagnostics as Colossal. Monthly roundups are supported; standalone tagged announcements are not. Unresolved shorteners, grouped listings, and shared landing pages require human review. Unknown/empty layouts must not be accepted as successful imports. See the [Hyperallergic runbook](HYPERALLERGIC.md); never log article HTML or entry text.

## Artwork Archive

Check `artworkArchiveEnabled` and the latest authenticated integration result; September 8 acceptance is historical and production checks failed with 403 on October 18. The adapter now uses the Cloudflare `BROWSER` binding; a local browser observation does not establish deployed access. Browser-service failure codes (`artwork_archive_browser_*`) differ from origin HTTP failures. Missing metadata, an unexpected redirect, a non-HTML response, or an oversized envelope/body fail closed. `public_fetch_access_challenge` identifies `cf-mitigated: challenge`; its bounded `diagnostics` contain the HTTP status and a validated Cloudflare Ray ID for publisher support. An ordinary rejection remains `public_fetch_http_403`. No challenge/error body is logged or parsed.

A challenge, unexpected redirect, unsupported layout/filter, missing or inconsistent page number, or empty guide fails inspection or increments source `failed`, retaining pending work. A detected challenge uses D1 error code `document_access_challenged` and preserves the cursor/content hash and terminal snapshots. Read the [Artwork Archive runbook](ARTWORK-ARCHIVE.md#access-incident--october-18-2026) before enabling. Pause ingestion and seek publisher-supported access if the hosted browser is challenged; do not transfer browser cookies or broaden the guide scope. Check source counters even on HTTP 200, and never count `skipped: true` as restored access.

## Classification

### Automatic classification could not produce a reliable structured result

This sentence appears only after both the full JSON-schema pass and smaller recovery pass fail. The item is deliberately held in `Possible Opportunities`.

Investigate:

- Workers AI service/model errors in logs;
- evidence size or a malformed/opaque newsletter body;
- an unexpected response envelope/schema issue;
- attachment parsing warnings; and
- repeated failures from the same template/sender.

The system already compacts oversized tracking URLs, bounds evidence sections, parses common response envelopes, and retries with a reduced schema. If a reproducible template still fails, create a synthetic fixture and improve response parsing/evidence construction or the recovery prompt. Do not bypass schema validation or auto-publish the fallback result.

### Wrong Notion/digest decision

Capture the generalizable evidence pattern without private data, add a classification regression test, then adjust deterministic policy or prompt wording. Check whether the issue is actually missing official-URL evidence or confidence demotion before changing the threshold.

## Notion

If reconciliation returns `502`, use its content-free `stage` value to isolate whether the failure occurred during managed-body update, ownership persistence, canonical-page property publication, or review-group finalization. Re-inspect before retrying because an earlier stage may already have completed safely.

### `pending_notion`

The structured classification is safe in D1. Verify `NOTION_ENABLED=true`, token/data-source access, and exact properties through `/admin/integrations`. The next batch retries `pending_notion` without needing raw MIME.

### Duplicate opportunity

Compare title year, canonical Website, Automation Key, and D1 ownership. Add positive and negative title-matching regression cases before extending entity resolution. Automated reconciliation prefers a manual page and trashes only proven automation-owned duplicates.

### Managed opportunity text was edited

The adapter found D1’s prior generated Markdown but not that exact text in the page. It moves the message to `notion_review` and refuses to overwrite possible manual edits. Use **Inspect Notion review queue**. A `page_missing` entry stays in review without blocking other page groups; inspect its identity separately before any recreation. Lookup/API errors still fail closed. Choose `refresh_managed` only when the report says the content is exact or formatting-equivalent; otherwise use `preserve_manual`, which leaves the body untouched and limits future automation to properties.

### Truncated Notion Markdown

The API did not return the complete page, so replacement is unsafe and the item moves to `notion_review`. Preserve the body as manual or shorten/archive it deliberately; never proceed with partial replacement.

### Need to remove a bad automated page

Use Notion UI trash or the exact-page authenticated workflow described in [Admin API](API.md#post-adminnotiontrash). Verify the target page ID first. Trashing is recoverable in Notion.

## Retention and failed messages

R2 cleanup intentionally leaves D1 classifications and errors. A failed message stops automatic queue selection at four attempts. Fix the cause and deliberately re-import/requeue it; if its raw key was expired and cleared, source re-import resets attempts and returns it to `queued`.

See [Operations](OPERATIONS.md) for normal state meanings and [Security](SECURITY.md) for incident response.
