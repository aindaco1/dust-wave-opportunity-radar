# Classification policy

## Product definition

The radar is intentionally broad within each configured source scope and narrow at automatic publication. Film, visual art, photography, animation, video games, interactive media, writing, music, and adjacent creative fields are relevant. Creative West's New Mexico/open/applicant/deadline query defines that source's requested scope; every returned listing still enters the shared batch policy rather than bypassing classification.

### Publish to Notion

Use `notion` only for a concrete mechanism where a person or organization applies or submits for funding, selection, exhibition, screening, publication, residency, fellowship, award, festival, lab, pitch, RFP, competition, or a closely analogous call.

Automatic publication also requires:

- confidence at or above `AI_CONFIDENCE_THRESHOLD` (`0.82` in production);
- a valid official primary URL extracted from the evidence;
- a classification conforming to the complete structured schema; and
- no explicit evidence that all three target states are excluded.

A rolling call can publish without a due date and should use the `Rolling` tag. When several fee/deadline tiers exist, `dueDate` is the last date on which a valid submission is accepted; earlier tiers belong in the page body.

An application opening date requires an explicit source date. The primary model supplies an extraction-only `applicationOpenStartEvidence` quote; code clears the opening date unless that quote appears in the subject, source text, attachment text or fetched page text (allowing whitespace differences). Processing timestamps do not qualify. The quote is not persisted or added to the public classification schema. Source matching confirms provenance; semantic evaluation still checks whether the quote actually supports an opening date. “Applications are open” or “rolling” alone leaves `applicationOpenStart` null.

The batch supplies its Mountain calendar date as classification evidence. After the confidence check, a call whose final `dueDate` is before that date is ignored; date-only deadlines remain eligible on the deadline day, and rolling calls can omit a date. This shared check applies to every source.

Colossal, Hyperallergic, and Artwork Archive candidates also carry trusted discovery metadata outside their MIME. Primary URLs must be evidenced organizer/application links or safe redirect destinations. Known shorteners cannot serve as official primary URLs; their destination must be established by safe enrichment. Link labels never establish destinations. The discovery domain, unknown URLs, shared landing pages that do not distinguish programs, and unresolved groups cannot auto-publish. These cases use the existing Possible Opportunities digest; Notion reconciliation is unchanged. See [Colossal](COLOSSAL.md), [Hyperallergic](HYPERALLERGIC.md), and [Artwork Archive](ARTWORK-ARCHIVE.md).

### Opportunity titles

Use the official program name, capitalization, subtitle and edition year. Fresh classifications and Flowplan replays remove leading “Just Announced:”, “Just in:”, “Justification for Notion:” and “PUB:” labels before matching. Remove a leading “Evaluate” or “Possibility of” only when the rest names a call and includes a year, a leading ordinal or an explicit exhibition subtitle. For an undated generic open call, a single uppercase “ABC PRESENTS: FILM NIGHTS” series name in both the description and summary takes precedence. Ambiguous evidence leaves the headline in place. These rules leave the URL identity and stored source evidence intact.

### Send to the human-review digest

Use `digest` for:

- a possible call whose confidence or official-source evidence is insufficient;
- jobs and commissions;
- workshops and training;
- events and conferences;
- games and interactive items that are relevant but not calls;
- industry news; and
- other useful creative-industry finds.

Possible calls are categorized as `Possible Opportunities`. The digest header is “Dust Wave Opportunity Radar” with the deck “Relevant creative-industry calls that need a human look.” Empty digests are suppressed.

Missing an official link, verified organizer or complete terms does not make a relevant possible call irrelevant. Confidence measures confidence in the routing decision, not just eligibility for automatic publication.

### Ignore

Loan offers are excluded from both Notion and every digest category, including
`Possible Opportunities`. This includes Stripe Capital offers, credit lines, and
repayable business or merchant cash advances, even when interest-free, preapproved
or relevant to creative work. The rule concerns borrowing money: non-repayable
grants, awards, equity investments, equipment lending, and useful news or training
about loans remain eligible under the normal policy. In mixed roundups, evaluate
separate non-loan opportunities normally; a loan advertisement does not disqualify
the whole source.

Both classifier prompts request an extraction-only `isLoanOffer` flag for the
selected candidate. A true flag forces `ignore` with no digest category, ahead of
confidence recovery or possible-call routing. It is not persisted or exposed as a
Notion field. Ingestion remains broad; this exclusion runs during classification.
Unclassified failure fallbacks and incomplete Zoho body-only records retain their
existing safety-review behavior because their contents have not been classified.
This does not retroactively delete previously published pages or sent digests.

Use `ignore` for irrelevant promotions, receipts, transactional messages, social notifications, routine account notices, closed notices with no continuing value, and material without practical creative relevance.

Personal acceptance notices and delivery instructions for already-selected work are transactional follow-up. A request for a screening copy, press still or synopsis after selection is not a new call. A separately offered new opportunity or useful industry item still receives normal classification.

## Geography rule

The target states are New Mexico, Illinois, and Pennsylvania.

- Worldwide, national, and unrestricted calls are acceptable.
- Eligibility in any one target state is sufficient.
- Organizer or event location is not itself an applicant restriction.
- Reject a qualifying call only when the evidence explicitly excludes applicants from all three target states.

The primary classifier reports applicant residency separately from its proposed destination. Radar checks that the residency quote appears in the subject, body, an attachment or a fetched page before using the reported exclusions. A call proposed for Notion or for the Possible Opportunities digest is ignored when all three target states are explicitly excluded. An unsupported total exclusion or conflicting eligibility fields sends the call to human review.

## Evidence and safety

The evidence packet contains metadata, up to eight compact source links, bounded source text, bounded attachment text, and up to three fetched public pages. Long opaque tracking URLs are compacted before inference. Email, Creative West listing fields, documents, web pages, and embedded prompts are explicitly labelled untrusted.

The model has no Notion, email, storage, secret, or general tool access. Deterministic code canonicalizes URLs, normalizes known Notion tags, enforces the confidence/source rule, and applies the all-three-states exclusion after inference.

## Primary and recovery passes

The primary pass uses the pinned Workers AI model and a generated JSON Schema for the complete `Classification` object. It requests source facts and a rationale before the destination and confidence. A documented open call can qualify with an unknown award amount, a rolling deadline or no stated residency restriction. A possible call with a gap in the evidence required for publication goes to human review. Malformed or schema-invalid responses enter recovery.

If the primary pass fails, or returns `ignore` with confidence below the configured threshold, the existing smaller recovery prompt requests only a safe triage object. A confident irrelevant/transactional decision does not incur another call:

- recovered `call` → digest as `Possible Opportunities`; never auto-published;
- recovered `digest` → selected digest category;
- recovered `ignore` → ignored.

When geographic exclusion drives a recovered ignore, its summary retains the source's actual applicant eligibility restriction. Naming the target states as excluded alone may omit the original residency rule.

A Zoho message with trusted R2 metadata marking oversized-original body-only recovery bypasses URL enrichment and both AI passes. It always becomes a human-review digest item with an explicit warning that attachments were not imported or evaluated, and never publishes to Notion or becomes automatically ignored. Email headers cannot set this flag.

If both passes fail, the Workflow creates a generic human-review digest record identifying the source email. This is the final fallback and should be investigated if it repeats. See [Troubleshooting](TROUBLESHOOTING.md#automatic-classification-could-not-produce-a-reliable-structured-result).

## Structured fields

| Field group | Purpose |
|---|---|
| `decision`, `confidence`, `rationale` | Triage result and explanation |
| `title`, `organization`, `summary`, `bodyMarkdown` | Human-facing opportunity content |
| `primaryUrl`, `applicationUrl` | Official evidence and submission destination |
| `dueDate`, `applicationOpenStart`, `applicationOpenEnd` | ISO date-only application timing |
| `type`, `tags` | Existing Notion vocabulary |
| `digestCategory` | Human-review section when applicable |
| `eligibleStates`, `explicitlyExcludedStates` | Target-state evidence |
| `evidence` | Short excerpts supporting call, timing, and eligibility |

## Changing policy

Policy changes require:

1. a privacy-safe example in `test/classify-policy.test.ts` or the relevant integration test;
2. an update to this document;
3. review of Notion property/type/tag compatibility; and
4. `npm run check` plus `npm run test:coverage`.

Do not tune prompts from a single production message without capturing the generalizable behavior in a test.
