# Data model

D1 is the operational source of truth. Migrations are ordered and append-only in `migrations/`; migration 0010 extends the messages source constraint with `humanities` and records schema version 10 locally. The previously deployed schema marker was 8. Migration 0008 adds Artwork Archive and was applied to production on September 8, 2026; see [Artwork Archive acceptance](ARTWORK-ARCHIVE.md#production-acceptance--september-8-2026). Migration 0007 was applied to production on September 4, 2026; see [Hyperallergic acceptance](HYPERALLERGIC.md#production-acceptance--september-4-2026). Future remote migrations still require explicit authorization.

## Tables

### `messages`

One row per source item, unique on `(source, external_id)`. Sources are `hey`, `zoho`, `creative_west`, `colossal`, `hyperallergic`, and `artwork_archive`. It stores source/mailbox metadata, R2 keys, classification JSON, canonical URL, retry state, and bounded error detail. Creative West external IDs combine the upstream source/ID with a content digest, so unchanged snapshots deduplicate while substantive listing updates are reprocessed. `raw_r2_key` becomes an empty string after retention cleanup; `parsed_r2_key` becomes `NULL`.

`discovery_context_json` stores validated discovery URL, organizer/application URLs, ambiguous shared URLs, and a grouped-program review flag for public discovery candidates. It is separate from untrusted MIME and loaded into the shared policy.

### `source_documents`, `source_document_messages`, and `source_http_cache`

These shared tables persist Colossal and Hyperallergic article month/URL/publication metadata, HTTP validators, a content hash, next-entry cursor, pending/retry state, checked time, and links to message snapshots. State is scoped by source. Artwork Archive reuses these tables for a fixed evergreen guide with an empty `roundup_month` and unknown publication date. They hold no guide/article/feed bodies. Pending documents and documents linked to expired queued/failed snapshots remain eligible beyond the normal month window. Feed validators advance only after discovered work is durable. Shared document processing persists pending state before entry writes, ensuring interruption or safety-check failure cannot be hidden by a later 304. See [Colossal](COLOSSAL.md) and [Hyperallergic](HYPERALLERGIC.md).

Artwork Archive records a detected Cloudflare challenge as `last_error_code='document_access_challenged'`; other document-level failures retain `document_sync_failed`. Both keep the existing content hash/cursor, set `pending=1`, and clear validators so recovery requests a fresh body. This uses the existing error column and requires no migration. Request IDs stay in authenticated inspection responses, not D1.

### `opportunities`

Maps a stable automation key to a Notion page, latest source item, canonical URL, title/organization, observation/publish timestamps, the last `managed_markdown`, and `body_management`. The managed Markdown is not a visible marker; it is the exact prior generated body text used to replace only automation-owned content safely. `body_management='manual'` means automation may update properties but never the page body.

`notion_page_id` is unique in practice during upsert. When a new automation key resolves to the same Notion page, the old mapping is deleted in the same D1 batch.

### `digest_items`

One rolling row per message. It stores category, title, summary, public URL, deadline, sender label, receive time, sent time, and run ID. `sent_at IS NULL` is the delivery queue.

### `runs`

One row per Workflow instance ID with scheduled/start/completion time, status, seven outcome counts, and bounded failure detail. `pending_notion_count` records retryable Notion failures; `notion_review_count` records permanent body-safety conflicts requiring an explicit operator decision. Duplicate IDs are ignored.

### `source_checkpoints`

One receive-time cursor per `(source, mailbox)`. Zoho subtracts one hour from the cursor when reading to create a safe overlap. Creative West uses deterministic snapshot IDs rather than a cursor.

### `app_config`

Schema/version and historical safe-default feature flags. Runtime feature flags are read from Worker variables; do not treat these rows as the live production switch without changing the application design.

## Message state machine

```mermaid
stateDiagram-v2
  [*] --> queued: source upsert
  queued --> processing: atomic claim
  failed --> processing: retry, attempts < 4
  processing --> processing: reclaim after 15 min stale
  processing --> pending_notion: valid qualifying call
  pending_notion --> processing: Notion enabled retry
  processing --> notion_review: body ownership conflict
  notion_review --> notion: explicit safe reconciliation
  processing --> notion: Notion create/update succeeds
  processing --> digest: digest item persisted
  processing --> ignored: no action required
  processing --> failed: parsing/storage/unhandled failure
  processing --> pending_notion: retryable Notion publish failure
  notion --> [*]
  digest --> [*]
  ignored --> [*]
```

`attempts` increments on every claim. Queue selection includes `queued` and `failed` rows with retained raw MIME and fewer than four attempts, stale `processing` rows, and `pending_notion` only while Notion publishing is enabled. `notion_review` is not retried automatically; reconciliation either refreshes formatting-equivalent managed text or preserves the existing page body as manually owned.

## Content retention

| Content | Store | Retention |
|---|---|---|
| Raw RFC 822 MIME, synthetic listing MIME, and binary attachment content | R2 | 24 hours from ingestion by current production config |
| Parsed source JSON and extracted attachment text | R2 | Same cleanup path as raw MIME |
| Structured classification and rationale/evidence | D1 `messages` | Operational history; no automatic expiry currently |
| Digest metadata | D1 `digest_items` | Operational history; no automatic expiry currently |
| Notion identity and managed Markdown | D1 `opportunities` | Required for future reconciliation |
| Source cursors and run counts | D1 | Operational history |

The cleanup batch lists both expired R2 keys, deletes in groups of at most 500, then clears only their references. A failed row with an expired empty raw key is requeued with attempts reset if that source item is imported again. Public-source snapshot ingestion also restores expired queued payloads without resetting successful terminal messages.

## Migration procedure

1. Add the next `migrations/NNNN_description.sql` file.
2. Update the `schema_version` row in that migration.
3. Add the filename to `test/support/d1.ts` so tests apply production migrations in order.
4. Update this document and add a migration/state test.
5. Run `npm run migrate:local`, `npm run check`, and `npm run test:coverage`.
6. Run `npm run migrate:remote` only as an explicitly authorized production change, before deploying code that requires the schema.

## Retired newsletter migration

Migration `0009_add_newsletter.sql` was applied for a superseded prototype and remains unchanged in the migration history and test adapter. Radar no longer uses its `newsletter_editions` and `newsletter_summaries` tables. The active member newsletter has an independent database in the [standalone service](NEWSLETTER.md); do not confuse these unused tables with its delivery records.

## Oversized Zoho recovery metadata

Original-message retrieval remains capped at 25 MiB. On a declared or streamed size overflow, the adapter retrieves the bounded content endpoint and stores body-only MIME with service-owned R2 custom metadata `ingestionWarning: zoho_original_too_large`. Parsing carries that flag into the protected parsed payload; it forces an explicit human-review digest. Attachments and the full original remain in Zoho. Empty or failed body recovery remains a retryable ingestion failure and retains the checkpoint. Successful storage/upsert advances the checkpoint using the existing source identity. Retention is unchanged; no new D1 schema is required.

## Destination history for the Flowplan preview

Migration 0011 adds an empty `opportunity_destinations` table for stable entity IDs, destination record identity, management state, version, baseline hash and managed Markdown. It does not backfill or modify existing Notion IDs, workflow status or digest receipts. Each entity has at most one record per provider. A managed Flowplan record requires an independent baseline and version. The [preview](FLOWPLAN.md) needs no production migration.

The scheduled Flowplan path reuses the existing message enum and run counters. A `notion_review` status holds the classification before publication and on uncertainty. A `notion` status means the publication completed. For the Flowplan path only the provider-specific destination stores the resulting record ID. The legacy opportunities table and retry queue stay separate. Imported review hashes prove an unchanged projection only. They cannot authorize an edit.
