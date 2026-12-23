import { DomUtils, parseDocument } from "htmlparser2";
import { htmlToText } from "../email/parse";
import { sha256Hex } from "../util/crypto";
import { localBatchSlot } from "../util/dates";
import { fetchPublicText } from "./public-fetch";
import { ingestPublicSnapshot } from "./public-snapshot";

// Reviewed program pages only. Never crawl links from award descriptions.
export const programs = {
  taos: { name: "Taos Center for the Arts", url: "https://tcataos.org/calls-for-submission/" },
  neh: { name: "National Endowment for the Humanities", url: "https://www.neh.gov/program/media-projects" }
};
type Program = keyof typeof programs;
const plain = (html: string) => htmlToText(html).replace(/\s+/g, " ").trim();
const monthNames = "January February March April May June July August September October November December".toLowerCase().split(" ");
function dateAfter(text: string, label: RegExp) {
  const match = label.exec(text);
  if (!match) return "";
  const date = /^[\s:,-]*(?:[a-z]{3,9},\s*)?([a-z]+)\s+(\d{1,2}),?\s+(20\d\d)\b/i.exec(text.slice(match.index + match[0].length, match.index + match[0].length + 50));
  if (!date) return "";
  const month = monthNames.indexOf(date[1]!.toLowerCase()) + 1;
  if (!month) return "";
  const day = [date[3], String(month).padStart(2,"0"), date[2]!.padStart(2,"0")].join("-");
  const ms = Date.parse(day);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === day ? day : "";
}

export function currentCalls(program: Program, html: string, today: string) {
  const dom = parseDocument(html);
  const taos = program === "taos";
  const sections = DomUtils.getElementsByTagName(taos ? "details" : "main", dom.children);
  const calls = [];
  for (const section of sections.slice(0,25)) {
    const title = taos ? plain(DomUtils.getInnerHTML(DomUtils.getElementsByTagName("summary", section)[0] ?? section)).slice(0,180) : "Media Projects";
    const text = plain(DomUtils.getInnerHTML(section));
    const deadline = dateAfter(text, taos ? /submissions due|submission deadline/i : /\bdeadline\b/i);
    if (!title || !deadline || deadline < today || /deadline for this cycle has passed|applications (?:are )?closed|submissions (?:are )?closed/i.test(text)) continue;
    if (!taos) {
      const opens = dateAfter(text, /application available(?: \(anticipated\))?/i);
      if (!opens || opens > today) continue;
    }
    const routes = DomUtils.getElementsByTagName("a",section).filter(link =>
      /apply|submission form|application form/i.test(DomUtils.textContent(link)))
      .map(link => link.attribs.href ?? "").filter(url => taos
        ? /^https:\/\/(?:docs\.google\.com\/forms\/|forms\.gle\/|tcataos\.org\/)[^\s]+$/i.test(url)
        : /^https:\/\/(?:www\.)?grants\.gov\/search-results-detail\/\d+\/?$/.test(url));
    const unique = [...new Set(routes)];
    if (unique.length === 1) calls.push({title, deadline, url: unique[0]!, text: text.slice(0,12000)});
  }
  return calls;
}

export async function syncHumanities(env: Env, at: Date) {
  const today = localBatchSlot(at, "America/Denver").dateLabel;
  const counts = { ingested: 0, unchanged: 0, failed: 0 };
  for (const key of Object.keys(programs) as Program[]) {
    const source = programs[key];
    try {
      const page = await fetchPublicText(source.url, {contentTypes: ["text/html"]});
      if (page.finalUrl !== source.url) throw new Error("unexpected_program_redirect");
      for (const call of currentCalls(key,page.text,today)) {
        const externalId = await sha256Hex(JSON.stringify([key,call.title,call.deadline,call.url]));
        const saved = await ingestPublicSnapshot(env,{
          source: "humanities", externalId, namespace: "humanities", mailbox: "Opportunities",
          senderName: source.name, subject: call.title, receivedAt: at.toISOString(),
          discoveryContext: { sourceUrl: source.url, officialUrls: [call.url], ambiguousUrls: [], requiresReview: false },
          mime: () => [
            `Message-ID: <humanities-${externalId}@dustwave-opportunity-radar>`,
            `Subject: ${call.title.replace(/[\r\n\0]/g, " ")}`, `Date: ${at.toUTCString()}`,
            'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: 8bit", "",
            source.name, source.url, `Deadline: ${call.deadline}`, `Apply: ${call.url}`, call.text
          ].join("\r\n")
        });
        if (saved.ingested) counts.ingested++;
        else counts.unchanged++;
      }
    } catch { counts.failed++; } // A source outage must not stall the mail batch.
  }
  return counts;
}
