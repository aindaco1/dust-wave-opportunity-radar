# Testing

The offline test suite is fast, privacy-safe, and layered around production risks. It uses Vitest in Node plus Wrangler's local integration harness and does not contact Cloudflare, HEY, Zoho, Creative West, Notion, or public websites. The default `npm run check` additionally runs live Cloudflare classifier and Jev inference on committed fictional examples; see [Jev evaluation](JEV-EVALUATION.md).

Vitest and its V8 coverage provider must have matching locked versions. Run commands from the repository root with Node 24 from `.nvmrc`. The [Vitest 5 migration guide](https://vitest.dev/guide/migration/) describes changes including clearing mock call history before each test and stricter coverage path matching. Keep the existing `src/**/*.ts` coverage scope and thresholds when updating the runner, and compare the covered source-file set with the previous report.

## Commands

```bash
npm test                 # all tests once
npm run test:watch       # focused local iteration
npm run test:coverage    # tests plus enforced coverage floors
npm run docs:check       # required docs, local links, and ATX heading anchors
npm run typecheck        # Cloudflare generated-type check + TypeScript
npm run deploy:dry       # production bundle without upload
npm run check            # offline gate, dependency audit, live classifier/Jev
npm run check:offline    # credential-free quality gate used by hosted CI
npm run security:audit   # online npm audit of all locked dependencies
npm run test:jev         # live semantic evaluation only
npm run test:jev:preview # zero-inference preview, not semantic acceptance
```

Coverage floors apply to `src/**/*.ts`: 75% statements, 65% branches, 75% functions, and 75% lines. The thresholds are a regression floor, not a substitute for risk-based assertions.

## Dependency audit

`npm run security:audit` queries npm's public advisory service without application
credentials or source mail. Both `npm run check` and the required CI job run it;
`check:offline` remains independent of that service. Moderate, high and critical
findings fail. Missing or contradictory evidence fails as incomplete, never as a
clean audit. Exit codes are 0 for passed, 1 for findings and 2 for incomplete.

The adapter reuses `@dustwave/release-core/dependency-audit` 0.4.0 at the existing
Platform commit `816da7b52ed346025f5bbe3a7a420e9ad7c4a815`. No Platform source or
pointer changes are needed. Radar owns the full-dependency scope and moderate
threshold; the shared helper owns report validation and bounded retries. Each
process has a 45-second deadline; only transient failures retry, at most three
attempts with 5/10-second backoff. Installer scripts are disabled for audit.
`dependency-audit.test.ts` characterizes blocked transitive findings, complete
clean reports, incomplete results, retry limits and private-error suppression.
The [Actions review](ACTIONS-REVIEW-2026-10-04.md) records the original failures.

Radar overrides `smol-toml` to `^1.9.1` because the immutable Release Core 0.4.0
package pins vulnerable 1.7.1. The lockfile selects the tested patched version;
the Platform gitlink and shared audit implementation remain unchanged. Remove
this override when an independently reviewed Platform update supplies a patched
dependency and the full audit still passes. See the [October 13 repair](ACTIONS-REVIEW-2026-10-13.md).

Rollback removes the local adapter, audit commands/CI step, Release Core
dependency and pin assertions together, then runs `npm ci` and the prior checks.
Other consumers and the Platform pointer remain unchanged. Security dependency
fixes can be retained independently.

The [October 27 repair](ACTIONS-REVIEW-2026-10-27.md) updates the full locked graph,
raises the compatible `undici` floor to `^7.30.1`, and adds MIME header-budget
regressions. [Wrangler 4.173.1](CONTRIBUTING.md#toolchain-updates) supersedes
that override with a direct Undici pin. The audit scope, severity threshold
and coverage floors are unchanged.

## Test layers

| Area | Files | What is verified |
|---|---|---|
| Policy and schemas | `classify-policy.test.ts`, `config.test.ts` | decision rules, loan-offer exclusion in primary/recovery passes, uncertain-ignore recovery, source-grounded opening dates, tags/URLs, model pin, invalid config |
| Jev evaluation contracts | `jev-evaluation.test.ts` | exact/semantic/calibration result composition, negative controls, uncertainty, partial failures, credential boundaries and bounded classifier transport; fully mocked |
| Parsing and boundaries | `parse.test.ts`, `util.test.ts` | MIME (including cumulative inline-forward and short-line header budgets), PDF/DOCX, URL hygiene, bounded bodies, crypto/date utilities |
| Shared public sources | `public-source-helpers.test.ts` | Snapshot identity, terminal preservation, expired-failure recovery, partial-write cleanup, bounded MIME and conditional RSS fetch |
| Network safety | `web-enrichment.test.ts` | SSRF guard, safe redirects, content types, rank/cap |
| Toolchain | `toolchain.test.ts` | Generated types match workerd, installer permissions match exact workerd/esbuild versions, Wrangler resolves its pinned Undici version, and Vitest matches the coverage provider |
| Documentation | `docs.test.ts` | Stale local heading anchors fail; valid cross-file/same-page anchors and code examples are handled; missing files and required current documents remain checked |
| Colossal | `colossal-parser.test.ts`, `colossal.test.ts`, `discovery-policy.test.ts` | Named-month discovery, featured/individual entries, safe official evidence, cross-month dedupe/shared URLs, source caps/cursors, archive fallback, conditional requests, expired payload recovery, and closed-call dates |
| Artwork Archive | `artwork-archive-browser.test.ts`, `artwork-archive-parser.test.ts`, `artwork-archive.test.ts`, `workflow.test.ts`, `database.test.ts` | Hosted-browser origin metadata/challenges/byte caps, exact guide/filter, complete card evidence, snapshot stability, access/layout failures, resumable caps, expired recovery, collision-safety interruption, migration preservation, disabled/route boundaries, and shared publication outcomes |
| Hyperallergic | `hyperallergic-parser.test.ts`, `hyperallergic.test.ts`, `discovery-policy.test.ts` | Monthly-only discovery, observed Ghost heading families, multiple listings per paragraph, continuation text, shortener evidence, grouped/shared URLs, safe limits, dedupe, cached/partial recovery, and disabled-source behavior |
| Ingestion adapters | `email-worker.test.ts`, `email-runtime.test.ts`, `zoho.test.ts`, `creative-west.test.ts` | HEY limits/cleanup, production-shaped Email Worker streams with local R2/D1, OAuth/account/folders, MIME/fallback, checkpoints, exact public-feed filters/window, and snapshot dedupe |
| HEY CLI qualification | `hey-cli-fidelity.test.ts`, `hey-cli-verify.test.ts`, `email-worker.test.ts` | exact topic/posting identity separation; legacy repeat import and expired-row recovery; forwarded identity boundary; fail-closed attachment reconciliation and nonempty sample requirement; redacted subprocess failures and cache cleanup, using synthetic fixtures only |
| HEY CLI recovery | `hey-cli-recovery.test.ts`, `parse.test.ts` | failed-expired-only guard; historical cutoff using zoned original timestamps; incomplete/edited-content refusal; per-message attachment ownership, size and PDF signatures; Unicode MIME; real D1/R2 importer and DOCX parsing; PDF parsing with PDF or generic MIME types; downstream preservation and no-write repeat; secret-free CLI help/errors |
| Persistence | `database.test.ts` | real migrations, uniqueness, state machine, stale claims, retention, runs |
| Notion | `notion.test.ts` | schema, generated heading/line-break normalization, find-before-create, manual-page preference, safe body update, exact old-body matching, explicit body ownership, guarded newest-message page-group reconciliation, duplicate trash ownership |
| Rendering/delivery | `digest.test.ts` | copy, escaping, category order, compaction, binding request |
| Entrypoints/orchestration | `index.test.ts`, `workflow.test.ts`, `hyperallergic.test.ts` | Colossal/Hyperallergic source-only routing and multiple extracted entries through Notion/digest/ignore with empty repeat suppression; auth/routes, scheduling, content-free durable step outputs, complete outcome accounting, bounded message-preparation concurrency |

## D1 test adapter

`test/support/d1.ts` wraps Node’s built-in SQLite engine in the subset of the D1 interface the application uses. Every test database applies the real migration files in order. This validates SQL constraints, conflict behavior, SQLite date expressions, atomic batches, and state queries without needing a remote database.

When adding a migration, add its filename to the adapter’s migration list and add a migration/state assertion. The adapter is intentionally small; extend it only when production code begins using another D1 method.

## Cloudflare runtime shim

Vitest aliases `cloudflare:workers` to `test/support/cloudflare-workers.ts`. The shim supplies enough `WorkflowEntrypoint` behavior to instantiate the real Workflow class under Node. It does not claim to emulate Cloudflare durability or scheduler infrastructure. `npm run deploy:dry` is the complementary bundle/runtime compatibility gate; production integration checks remain explicit operator actions.

`email-runtime.test.ts` closes the most important gap in that shim. Wrangler's local integration harness dispatches a real `email()` event to the production ingestion function with local R2 and D1 bindings. The test verifies fixed-length streaming, durable object size, D1 queue state, idempotent redelivery, privacy-safe logs, and a five-second local responsiveness budget. Its dedicated `test/wrangler.email.jsonc` intentionally omits remote AI, Workflow, email-sending, and production credentials.

## External API tests

The separately selected `jev.live.ts` suite is the deliberate exception: it calls
Cloudflare using only the fixed synthetic corpus. It reuses the production
classifier and shared Platform Jev adapter. See [commands, credentials and result
interpretation](JEV-EVALUATION.md). It never runs under `npm test` or coverage.

Stub global `fetch` and respond at the HTTP boundary. Assert the meaningful contract:

- exact host/path and method;
- authorization/version headers without real values;
- bounded/error behavior;
- write payload shape;
- state written after success; and
- cleanup or retry state after failure.

Always restore global mocks in `afterEach`. Avoid implementation-only call counts when a state/result assertion is stronger.

## Fixtures and privacy

Use invented domains such as `example.org`, fictional organizations, and synthetic MIME/PDF/DOCX content. Do not copy a production email, sender list, private opportunity URL, Notion response, HEY cookie, or OAuth payload into the repository. Keep fixtures small and inline unless reuse materially improves clarity.

`npm run verify:hey-cli-auth` is a separate opt-in check of an installed HEY binary against a loopback mock server with invented credentials only. It exercises missing/rejected credentials, expiry, HTTP 401 refresh, rotation, process restart, private file permissions, and cleanup. `HEY_CLI_TEST_BINARY` selects a specific build. It does not prove live HEY or GitHub authentication; see [HEY CLI qualification](HEY-CLI.md).

`creative-west.test.ts` verifies the exact effective portal filters, Mountain-time 31-day range, bounded synthetic MIME, snapshot dedupe/update behavior, disabled switch, inspection count, and malformed/upstream failure paths using only fictional responses.

## Adding a regression test

1. Reproduce the smallest general behavior at the lowest appropriate layer.
2. Assert both the desired positive case and a nearby negative case when matching, security, or dedupe is involved.
3. Confirm the test fails for the old behavior when practical.
4. Make the implementation change.
5. Run the focused test, then `npm run check` and `npm run test:coverage`.
6. Update the relevant reference/runbook if operator-visible behavior changes.

Production investigation may use redacted characteristics to design a fixture, but raw content must remain outside Git.
