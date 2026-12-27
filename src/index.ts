import { flowplanWriter, inspectFlowplan } from "./flowplan/client";
import { loadRuntimeConfig } from "./config";
import { ingestForwardedHeyEmail, ingestImportedHeyEmail, type ImportedHeyEmail } from "./ingest/email-worker";
import { inspectColossalConnection, syncColossal } from "./ingest/colossal";
import { inspectArtworkArchiveConnection, syncArtworkArchive } from "./ingest/artwork-archive";
import { inspectHyperallergicConnection, syncHyperallergic } from "./ingest/hyperallergic";
import { inspectCreativeWestConnection, syncCreativeWest } from "./ingest/creative-west";
import { inspectZohoConnection, inspectZohoMessage, recoverZohoMessage, syncZoho } from "./ingest/zoho";
import { PublicFetchError } from "./ingest/public-fetch";
import {
  inspectNotionReviewQueue,
  inspectNotionSchema,
  NotionReconciliationStageError,
  NotionReviewPageMissingError,
  reconcileNotionReview,
  trashNotionPage,
  type NotionReconciliationAction
} from "./notion/client";
import { readBoundedJson } from "./util/http";
import { timingSafeEqualText } from "./util/crypto";
import { batchSchedule, localBatchSlot } from "./util/dates";
import { logError, logInfo } from "./util/log";
export { OpportunityBatchWorkflow } from "./workflow/batch";

const worker = {
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    await ingestForwardedHeyEmail(message, env);
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const config = loadRuntimeConfig(env);
    const scheduledAt = new Date(controller.scheduledTime);
    const schedule = batchSchedule(scheduledAt, config.timezone, config.batchHours);
    if (!schedule) {
      logInfo("scheduled_tick_skipped", { scheduledAt: scheduledAt.toISOString() });
      return;
    }
    const instance = await env.BATCH_WORKFLOW.create(schedule);
    logInfo("batch_workflow_started", { instanceId: instance.id });
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        const config = loadRuntimeConfig(env);
        return Response.json({
          ok: true,
          service: "dustwave-opportunity-radar",
          timezone: config.timezone,
          batchHours: [...config.batchHours],
          notionEnabled: config.notionEnabled,
          ...(flowplanWriter(env) ? { flowplanEnabled: true } : {}),
          zohoEnabled: config.zohoEnabled,
          creativeWestEnabled: config.creativeWestEnabled,
          colossalEnabled: config.colossalEnabled,
          artworkArchiveEnabled: config.artworkArchiveEnabled,
          hyperallergicEnabled: config.hyperallergicEnabled
        });
      }

      if (url.pathname.startsWith("/admin/")) {
        if (!(await isAuthorized(request, env))) return Response.json({ error: "Unauthorized" }, { status: 401 });
        if (url.pathname.startsWith("/admin/notion/") && env.FLOWPLAN_PUBLISH !== undefined)
          return Response.json({ error: "Legacy destination disabled" }, { status: 403 });
        if (request.method === "POST" && url.pathname === "/admin/run") {
          const scheduledFor = new Date().toISOString();
          const instance = await env.BATCH_WORKFLOW.create({
            id: `manual-${crypto.randomUUID()}`,
            params: { scheduledFor, trigger: "manual", force: true }
          });
          return Response.json({ accepted: true, instanceId: instance.id }, { status: 202 });
        }
        if (request.method === "GET" && url.pathname === "/admin/runs") {
          const runs = await env.DB.prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT 25").all();
          return Response.json({ runs: runs.results });
        }
        if (request.method === "GET" && url.pathname === "/admin/integrations") {
          const config = loadRuntimeConfig(env);
          const writer = flowplanWriter(env);
          const destination = writer
            ? await inspectIntegration(() => inspectFlowplan(writer, localBatchSlot(new Date(), config.timezone).dateLabel))
            : env.FLOWPLAN_PUBLISH !== undefined ? { ok: false, error: "Publishing disabled" }
            : await inspectIntegration(() => inspectNotionSchema(env, config));
          const zoho = await inspectIntegration(() => inspectZohoConnection(env, config));
          const creativeWest = await inspectIntegration(() => inspectCreativeWestConnection(config, new Date()));
          const colossal = await inspectIntegration(() => inspectColossalConnection(config, new Date()));
          const hyperallergic = await inspectIntegration(() => inspectHyperallergicConnection(config, new Date()));
          const artworkArchive = await inspectIntegration(() => inspectArtworkArchiveConnection(env, config));
          const ok = artworkArchive.ok && destination.ok && zoho.ok && creativeWest.ok && colossal.ok && hyperallergic.ok;
          return Response.json({ ok, [writer ? "flowplan" : "notion"]: destination, zoho, creativeWest, colossal, hyperallergic, artworkArchive }, { status: ok ? 200 : 502 });
        }
        if (request.method === "GET" && url.pathname === "/admin/notion/review") {
          const config = loadRuntimeConfig(env);
          return Response.json({ items: await inspectNotionReviewQueue(env, config) });
        }
        if (request.method === "GET" && url.pathname === "/admin/zoho/message") {
          const config = loadRuntimeConfig(env);
          const messageId = url.searchParams.get("messageId") ?? "";
          const folder = url.searchParams.get("folder") ?? "";
          if (!/^\d{1,30}$/.test(messageId) || !config.zohoFolders.includes(folder)) {
            return Response.json({ error: "A numeric messageId and configured folder are required" }, { status: 400 });
          }
          return Response.json(await inspectZohoMessage(env, config, messageId, folder));
        }
        if (request.method === "POST" && url.pathname === "/admin/zoho/recover") {
          const config = loadRuntimeConfig(env);
          const input = await readBoundedJson<{ messageId?: string; folder?: string }>(request, 2_000);
          if (typeof input.messageId !== "string" || !/^\d{1,30}$/.test(input.messageId)
            || typeof input.folder !== "string" || !config.zohoFolders.includes(input.folder)) {
            return Response.json({ error: "A numeric messageId and configured folder are required" }, { status: 400 });
          }
          return Response.json(await recoverZohoMessage(env, config, input.messageId, input.folder));
        }
        if (request.method === "POST" && url.pathname === "/admin/sync/zoho") {
          const config = loadRuntimeConfig(env);
          return Response.json(await syncZoho(env, config));
        }
        if (request.method === "POST" && url.pathname === "/admin/sync/creative-west") {
          const config = loadRuntimeConfig(env);
          return Response.json(await syncCreativeWest(env, config, new Date()));
        }
        if (request.method === "POST" && url.pathname === "/admin/sync/colossal") {
          const config = loadRuntimeConfig(env);
          return Response.json(await syncColossal(env, config, new Date()));
        }
        if (request.method === "POST" && url.pathname === "/admin/sync/hyperallergic") {
          const config = loadRuntimeConfig(env);
          return Response.json(await syncHyperallergic(env, config, new Date()));
        }
        if (request.method === "POST" && url.pathname === "/admin/sync/artwork-archive") {
          return Response.json(await syncArtworkArchive(env, loadRuntimeConfig(env), new Date()));
        }
        if (request.method === "POST" && url.pathname === "/admin/notion/trash") {
          try {
            const input = await readBoundedJson<{ pageId?: string }>(request, 2_000);
            if (!input.pageId) return Response.json({ error: "pageId is required" }, { status: 400 });
            await trashNotionPage(env, input.pageId);
            return Response.json({ trashed: true, pageId: input.pageId });
          } catch (error) {
            const detail = error instanceof Error ? error.message : "Invalid request";
            return Response.json({ error: detail }, { status: 400 });
          }
        }
        if (request.method === "POST" && url.pathname === "/admin/notion/reconcile") {
          const input = await readBoundedJson<{ messageId?: string; action?: NotionReconciliationAction }>(request, 2_000);
          if (!input.messageId) return Response.json({ error: "messageId is required" }, { status: 400 });
          if (input.action !== "refresh_managed" && input.action !== "preserve_manual") {
            return Response.json({ error: "action must be refresh_managed or preserve_manual" }, { status: 400 });
          }
          try {
            const config = loadRuntimeConfig(env);
            return Response.json(await reconcileNotionReview(env, config, input.messageId, input.action));
          } catch (error) {
            const detail = error instanceof Error ? error.message : "Notion reconciliation failed";
            if (detail === "Notion review item was not found") {
              return Response.json({ error: detail }, { status: 404 });
            }
            if (error instanceof NotionReviewPageMissingError || detail.startsWith("Managed refresh is unsafe")) {
              return Response.json({ error: detail }, { status: 409 });
            }
            if (error instanceof NotionReconciliationStageError) {
              return Response.json({ error: "Notion reconciliation failed", stage: error.stage }, { status: 502 });
            }
            throw error;
          }
        }
        if (request.method === "POST" && url.pathname === "/admin/import/hey") {
          let input: ImportedHeyEmail;
          try {
            input = await readBoundedJson<ImportedHeyEmail>(request, 36_000_000);
            const result = await ingestImportedHeyEmail(input, env);
            return Response.json({ accepted: true, id: result.id }, { status: 201 });
          } catch (error) {
            const detail = error instanceof Error ? error.message : "Invalid import";
            return Response.json({ error: detail }, { status: 400 });
          }
        }
        return Response.json({ error: "Admin route not found" }, { status: 404 });
      }

      return Response.json({ error: "Not found" }, { status: 404 });
    } catch (error) {
      logError("http_request_failed", error, { path: new URL(request.url).pathname });
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  }
} satisfies ExportedHandler<Env>;

export default worker;

async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  const token = header.startsWith(prefix) ? header.slice(prefix.length) : "";
  return timingSafeEqualText(token, env.ADMIN_TOKEN);
}

async function inspectIntegration<T>(operation: () => Promise<T>): Promise<
  { ok: true; value: T } | { ok: false; error: string; diagnostics?: PublicFetchError["diagnostics"] }
> {
  try {
    return { ok: true, value: await operation() };
  } catch (error) {
    return {
      ok: false, error: error instanceof Error ? error.message : String(error),
      ...(error instanceof PublicFetchError ? { diagnostics: error.diagnostics } : {})
    };
  }
}
