import type { RuntimeConfig } from "../config";
import { listSourceDocuments, rememberSourceDocument, saveSourceDocumentProgress } from "../storage/source-documents";
import { sha256Hex } from "../util/crypto";
import { logInfo } from "../util/log";
import { ARTWORK_ARCHIVE_GUIDE, parseArtworkArchivePage } from "./artwork-archive-parser";
import { DiscoverySafetyError, syncDocumentEntries, type PublicSnapshotSource, type PublicDocumentSyncCounts } from "./public-document";
import { markAmbiguousEntries, type RoundupEntry } from "./roundup-parser";
import { PublicFetchError } from "./public-fetch";
import { fetchArtworkArchiveGuide } from "./artwork-archive-browser";

const source: PublicSnapshotSource = {
  id: "artwork_archive", label: "Artwork Archive", senderEmail: "opportunities@artworkarchive.com"
};

async function readGuide(env: Pick<Env, "BROWSER">): Promise<RoundupEntry[]> {
  const unique = new Map<string, RoundupEntry>();
  let bytes = 0;
  let lastPage = 1;
  for (let page = 1; page <= lastPage; page++) {
    const { text } = await fetchArtworkArchiveGuide(env, page);
    bytes += new TextEncoder().encode(text).byteLength;
    if (bytes > 6_000_000) throw new Error("artwork_archive_guide_size_limit");
    const parsed = parseArtworkArchivePage(text, page);
    if (parsed.lastPage === page && page < lastPage) throw new Error("artwork_archive_page_gap");
    lastPage = Math.max(lastPage, parsed.lastPage);
    for (const entry of parsed.entries) {
      unique.set(JSON.stringify(entry), entry);
      if (unique.size > 500) throw new Error("artwork_archive_guide_entry_limit");
    }
  }
  return markAmbiguousEntries([...unique.values()]);
}

export async function inspectArtworkArchiveConnection(env: Env, config: RuntimeConfig) {
  if (!config.artworkArchiveEnabled) return { matchingEntries: 0, skipped: true };
  const entries = await readGuide(env);
  return { matchingEntries: entries.length, skipped: false };
}

export async function syncArtworkArchive(env: Env, config: RuntimeConfig, runAt: Date): Promise<PublicDocumentSyncCounts & { skipped: boolean }> {
  const result = { extracted: 0, ingested: 0, unchanged: 0, cached: 0, unresolved: 0, failed: 0, deferred: 0, skipped: !config.artworkArchiveEnabled };
  if (!config.artworkArchiveEnabled) return result;
  if (Number.isNaN(runAt.valueOf())) throw new Error("artwork_archive_invalid_run_date");
  // This is an evergreen guide, not a named monthly roundup. Empty month is a stable document scope.
  await rememberSourceDocument(env.DB, source.id, { url: ARTWORK_ARCHIVE_GUIDE, month: "", publishedAt: "" });
  const document = (await listSourceDocuments(env.DB, source.id, [""])).find((doc) => doc.url === ARTWORK_ARCHIVE_GUIDE)!;
  try {
    const entries = await readGuide(env);
    const hash = await sha256Hex(JSON.stringify(entries));
    await syncDocumentEntries(source, env, document, { entries, hash }, runAt, 200, result);
  } catch (error) {
    // Incomplete collision guards must stop the batch before any candidate can publish.
    if (error instanceof DiscoverySafetyError) throw error;
    result.failed++;
    await saveSourceDocumentProgress(env.DB, document, {
      hash: document.content_hash, nextEntry: document.next_entry, pending: true,
      error: error instanceof PublicFetchError && error.diagnostics.accessChallenge
        ? "document_access_challenged" : "document_sync_failed",
      checkedAt: runAt.toISOString()
    });
  }
  logInfo("artwork_archive_sync_completed", { ...result });
  return result;
}
