import type { Classification, MessageSource } from "./types";
import { canonicalizeUrl } from "./email/parse";
import { sha256Hex } from "./util/crypto";
import { normalizeOpportunityMarkdown } from "./opportunity-markdown";

export async function opportunityAutomationKey(classification: Classification): Promise<string> {
  return sha256Hex(
    classification.primaryUrl ?? `${classification.organization ?? ""}|${classification.title.toLowerCase()}`
  );
}

const TITLE_NOISE = new Set([
  "a", "an", "and", "application", "applications", "apply", "call", "calls", "for", "of", "open",
  "deadline", "deadlines", "entries", "entry", "opportunity", "program", "programme", "register",
  "registration", "submission", "submissions", "submit", "submitting", "the", "to"
]);

export function meaningfulOpportunityTitleTokens(value: string): string[] {
  return [...new Set(
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((token) =>
        token.length > 1
        && !/^\d{4}$/.test(token)
        && !/^\d+(?:st|nd|rd|th)$/.test(token)
        && !TITLE_NOISE.has(token)
      )
  )];
}

export function opportunityTitlesLikelySame(left: string, right: string): boolean {
  const leftYears = titleYears(left);
  const rightYears = titleYears(right);
  if (leftYears.length && rightYears.length && !leftYears.some((year) => rightYears.includes(year))) return false;
  const leftTokens = meaningfulOpportunityTitleTokens(left);
  const rightTokens = meaningfulOpportunityTitleTokens(right);
  if (leftTokens.length < 2 || rightTokens.length < 2) return false;
  const rightSet = new Set(rightTokens);
  const intersection = leftTokens.filter((token) => rightSet.has(token)).length;
  const shorter = Math.min(leftTokens.length, rightTokens.length);
  const union = new Set([...leftTokens, ...rightTokens]).size;
  if (shorter === 2) return intersection === 2 && union === 2;
  return intersection === shorter || (intersection >= 3 && intersection / union >= 0.75);
}

function titleYears(value: string): string[] {
  return [...new Set(value.match(/\b(?:19|20)\d{2}\b/g) ?? [])];
}

export function websiteVariants(value: string | null): string[] {
  if (!value) return [];
  const canonical = canonicalizeUrl(value);
  if (!canonical) return [];
  const url = new URL(canonical);
  const variants = new Set<string>([canonical]);
  if (!url.hostname.startsWith("www.")) {
    const withWww = new URL(url);
    withWww.hostname = `www.${url.hostname}`;
    variants.add(withWww.toString());
  }
  for (const variant of [...variants]) {
    if (variant.endsWith("/")) variants.add(variant.slice(0, -1));
  }
  return [...variants];
}

export function sourceName(source: MessageSource): string {
  if (source === "hey") return "HEY";
  if (source === "zoho") return "Zoho";
  if (source === "colossal") return "Colossal";
  if (source === "hyperallergic") return "Hyperallergic";
  if (source === "humanities") return "Humanities";
  if (source === "artwork_archive") return "Artwork Archive";
  return "Creative West";
}

export function buildOpportunityMarkdown(classification: Classification): string {
  const applicationLine = classification.applicationUrl
    ? `- [Apply or submit here](${classification.applicationUrl})`
    : "- Use the official opportunity page linked above.";
  return `${normalizeOpportunityMarkdown(classification.bodyMarkdown)}

## Key dates and application

- Current deadline: ${classification.dueDate ?? "Rolling or not stated"}
- Application opens: ${classification.applicationOpenStart ?? "Not stated"}
- Application closes: ${classification.applicationOpenEnd ?? classification.dueDate ?? "Not stated"}
${applicationLine}

## Classification evidence

${classification.evidence.map((item) => `- ${item}`).join("\n") || "- No short evidence excerpt returned."}`.trim();
}

export function normalizeMarkdownForComparison(markdown: string): string {
  return markdown
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n+/g, "\n")
    .trim();
}
