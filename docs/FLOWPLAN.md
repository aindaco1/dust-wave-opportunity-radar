# Private Flowplan write preview

Run [the pure planner](../src/flowplan/preview.ts) locally with the current batch policy and read-only inputs. It has no delivery, HTTP, delete or database write path. The scheduled service uses the scoped writer below.

1. Use the Flowplan fork's scoped snapshot reader to validate the pinned database, field and view IDs, pagination and stable versions. Provide the independently expected database ID and schema version. An empty or inconsistent snapshot stops the replay.
2. Pass the Denver batch day and configured confidence threshold to `planFlowplan(snapshot, expected, day, threshold)`. Invoke the returned function once on the whole batch. Supply existing post-policy classifications, the source and a stable entity ID. Use the migration ledger for historical destinations. If an earlier publication has no mapped record, pass a destination with a null row ID. Never treat that as a new call.
3. Review proposals privately. A new call can propose creation. An existing record requires a unique match corroborated by its website and title. Duplicate keys, manual matches, missing mappings, partial bodies and conflicting edits require review. The prior managed text, matching capture and an unchanged Flowplan projection may prove a no-op. They cannot grant ownership. Only an independently established Flowplan baseline and matching record version permit an update proposal. Updates contain changed values and the expected version. No response belongs in logs.
4. Exercise creation, retry, duplicates and concurrent edits using [invented records](../test/flowplan-preview.test.ts). Keep real data outside Git. An approved future writer would need to recheck versions atomically and keep separate [provider history](DATA-MODEL.md). There is no permission to publish from this preview.

## Replaying reviewed history

A date range with only a closing date can use the deadline alone when the two values are identical. A different end without a start still needs review. Literal autolinks and Markdown escapes can prove a read-only import match when the original published text, independently verified row and proposal agree. Edit baselines still use the entire record.

For each reviewed historical decision, compare the original publication, migration mapping and current row. Save its returned `reviewKey` privately alongside the entity ID, evidence and decision. Pass a map from the approved entity IDs to those exact keys as the second argument to the batch function. Never accept the list wholesale or regenerate approvals on replay. A matched decision preserves the existing record or excludes an explicitly unmapped publication. It gives no write access. Changes to the proposal, source, mapping, review reason, schema or record invalidate the decision. Resolve merged aliases to the canonical row in the private ledger before recording decisions. Keep the former IDs in that ledger.

## Verify on Cloudflare

The [private Worker](../src/flowplan/verify.ts) uses [a separate entry point](../wrangler.verify.jsonc) without a recurring trigger, inbox, digest, publisher or public route. Give it a dedicated admin secret, `FLOWPLAN_DATABASE`, `FLOWPLAN_VERSION`, an Opportunities read token in `FLOWPLAN_TOKEN` and a separate paired `FLOWPLAN_SERVICE` secret. Keep publication off in Flowplan.

Pass the reviewed private ledger to an authenticated POST to `/verify`. Key it by the original publication ID without hyphens, with a `rowId` (null for missing), an optional pinned `reviewKey`, and optionally `imported` containing `snapshotHash` and `capturedMarkdown`. Map merged aliases before use. The Worker reads the current classifications and last managed text from D1. Unknown destinations stay in review. The separate review queue is hypothetical only, including anything marked create. No message or opportunity is changed. Compare the counts and individual decisions in a restricted environment.

## Scoped publisher

Use [the client](../src/flowplan/client.ts) only after policy, identity and history resolution. `verifyRadar` makes a read request only. The separate `publishFlowplan` function is for new calls and their subsequent edits, with a stable entity identity. It refuses imported destinations and legacy keys. It requires explicit publication on both sides. The scheduled batch requires a separate explicit switch before calling it.

Flowplan stores a receipt with the row change. Unchanged retries reuse the original result. If the response was lost, replan from a fresh snapshot with the same entity. A changed source, missing row, manual edit or conflict requires a fresh decision. Do not fall back to another provider. The receipt proves ownership only for that Flowplan record. No remote D1 migration is needed for verification. Keep reviewed imports separate from write ownership.

Before every proposed creation the client checks existing D1 publications by automation key, canonical URL and title. This also covers intentionally omitted publications without a Flowplan row. A matching publication or an unknown Source, Type or Tag option requires review. The writer never adds a database option. Check that every enabled feed has a matching Source option before cutover.

## Scheduled verification

Use the private verifier configuration. It binds a dedicated Cloudflare Workflow with no public route, cron, mailbox, sender or publication credentials. POST a UTC ISO `instant` to `/rehearse` through the authenticated service binding. Both this entry and the scheduled handler use the normal Denver batch slots. Outside a slot they skip. Duplicate ticks resolve to the same private instance. Check its final status and aggregate output, not just the start response.

Seed only independently reviewed imported row IDs, versions and projection hashes with management set to `review`. Preserve the original ledger separately, mapping merged IDs to a single canonical destination. Rehearsal checks these pins against a fresh scoped inventory, counts queued messages without consuming them and evaluates held classifications without advancing them. An absent inventory or a changed pin fails the check. Use the separate authenticated history replay above to verify all publications, including omitted or merged entries. Never give a Workflow the private ledger, message bodies or source credentials.

## Production and rollback

Only one publisher may run. The main batch accepts `FLOWPLAN_PUBLISH=true` only with `NOTION_ENABLED=false` and the scoped settings above. The server must also approve publishing. Never bind a writer to the private verifier. A required setting missing or simultaneous publishers stop the run. Omitting the switch preserves the legacy configuration. This switch does not control the digest or member newsletter.

Only freshly classified calls enter the new publisher. Use the canonical automation key as the stable identity. Imported matches stay read-only. Before marking a publication successful the batch re-reads Flowplan, verifies the server receipt and records the current version and baseline in D1. Ambiguous responses stay on hold for inspection. Do not replay the legacy queue against another provider.

Use separate credentials for the read-only verifier and the scheduled writer. The authenticated integration check confirms the writer capability without publishing. When Flowplan is selected the legacy administrative endpoints are blocked. The existing review digest links to the Opportunities database and the original sources. A newly held call enters the digest once. Old reviews are never requeued automatically.

An operator can invoke the production Workflow with trigger `verify-flowplan` and a UTC `scheduledFor` value. It checks access without pulling mail, claiming messages or changing records. Only with specific approval for one test, set `testDigest` to true once. This sends a labeled synthetic example to the configured digest recipient. Do not retry an ambiguous send.

For rollback, stop new runs, let running instances settle and compare Flowplan receipts and the digest ledger with the last legacy run. Restore the prior Radar Worker version, bindings and schedule together. Restore the prior Flowplan service scope, leaving the additive D1 schema and historical links intact. Reconcile new calls by identity before resuming the old destination. Never replay a sent digest or dual publish.
