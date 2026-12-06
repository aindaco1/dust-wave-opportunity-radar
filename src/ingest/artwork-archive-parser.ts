import { DomUtils } from "htmlparser2";
import { canonicalizeUrl } from "../email/parse";
import { isSafePublicUrl } from "./public-fetch";
import { normalizedRoundupText as normalized, roundupDom, type RoundupEntry } from "./roundup-parser";

const GUIDE_PATH = "/call-for-entry/west/guide-to-artist-grants-opportunities";
export const ARTWORK_ARCHIVE_GUIDE = `https://www.artworkarchive.com${GUIDE_PATH}?opportunity_search=&opportunity_category_filter%5B%5D=5`;
type HtmlNode = ReturnType<typeof roundupDom>["children"][number];
const hasClass = (node: HtmlNode, name: string) => "attribs" in node && (node.attribs.class ?? "").split(/\s+/).includes(name);

const MAX_GUIDE_PAGES = 10;

export function artworkArchivePageUrl(page: number): string {
  if (!Number.isInteger(page) || page < 1 || page > MAX_GUIDE_PAGES) throw new Error("artwork_archive_page_limit");
  return page === 1 ? ARTWORK_ARCHIVE_GUIDE : `${ARTWORK_ARCHIVE_GUIDE}&page=${page}`;
}

/** Normalize only the publisher's numbered pages of this exact filtered guide. */
export function artworkArchivePageNumber(value: string, base?: string): number | null {
  try {
    const url = new URL(value, base);
    if (!isSafePublicUrl(url.href) || url.protocol !== "https:" || url.port
      || !/^(www\.)?artworkarchive\.com$/.test(url.hostname) || url.pathname !== GUIDE_PATH) return null;
    const params = url.searchParams;
    const allowed = ["opportunity_category_filter[]", "opportunity_search", "page"];
    if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1)
      || params.get("opportunity_category_filter[]") !== "5" || params.get("opportunity_search")) return null;
    const number = params.get("page") ?? "1";
    if (!/^[1-9]\d*$/.test(number)) return null;
    const page = Number(number);
    return page <= MAX_GUIDE_PAGES ? page : null;
  } catch { return null; }
}

function lastLinkedPage(document: ReturnType<typeof roundupDom>, page: number): number {
  const pagers = DomUtils.findAll(node => hasClass(node, "pagination"), document);
  if (!pagers.length) {
    const orphan = DomUtils.getElementsByTagName("a", document).some(link =>
      (link.attribs.rel ?? "").split(/\s+/).includes("next") || /^next(?: page)?$/i.test(normalized(DomUtils.innerText(link))));
    if (page !== 1 || orphan) {
      throw new Error("artwork_archive_pager_unverified");
    }
    return page;
  }
  const linked = new Set<number>([page]);
  for (const pager of pagers) {
    const active = DomUtils.findAll(node => hasClass(node, "active") || node.attribs["aria-current"] === "page", pager);
    if (active.length !== 1 || normalized(DomUtils.innerText(active[0]!)) !== String(page)) {
      throw new Error("artwork_archive_page_mismatch");
    }
    for (const link of DomUtils.getElementsByTagName("a", pager)) {
      const href = link.attribs.href;
      if (!href && (active[0] === link || link.parent === active[0] || (link.parent && hasClass(link.parent, "disabled")))) continue;
      const target = href ? artworkArchivePageNumber(href, artworkArchivePageUrl(page)) : null;
      const label = normalized(DomUtils.innerText(link));
      const numbered = /^\d+$/.test(label);
      const nextArrow = !numbered && (link.attribs.rel ?? "").split(/\s+/).includes("next");
      if (target === null || (numbered && label !== String(target)) || (nextArrow && target !== page + 1)) {
        throw new Error("artwork_archive_pager_unverified");
      }
      linked.add(target);
    }
  }
  const last = Math.max(...linked);
  if (last > page && !linked.has(page + 1)) throw new Error("artwork_archive_page_gap");
  return last;
}

function blockText(node: HtmlNode): string {
  if ("data" in node && node.type === "text") return node.data;
  if (!("children" in node)) return "";
  const text = node.children.map(blockText).join("");
  return "name" in node && /^(?:div|section|fieldset|legend|p|li|ul|ol|br|h[1-6])$/.test(node.name) ? ` ${text} ` : text;
}

export function parseArtworkArchivePage(html: string, page: number): { entries: RoundupEntry[]; lastPage: number } {
  const document = roundupDom(html, "artwork_archive", true);
  const heading = DomUtils.findAll((node) => node.attribs.id === "guide-anchor", document)[0];
  const filter = DomUtils.findAll((node) => node.name === "select" && node.attribs.name === "opportunity_category_filter[]", document);
  const selected = filter.flatMap((node) => DomUtils.getElementsByTagName("option", node)
    .filter((option) => "selected" in option.attribs).map((option) => option.attribs.value));
  if (!heading || !/Western U\.S\./i.test(normalized(DomUtils.innerText(heading))) || selected.join(",") !== "5") {
    throw new Error("artwork_archive_scope_unverified");
  }
  const lastPage = lastLinkedPage(document, page);
  DomUtils.getElementsByTagName("nav", document).forEach(DomUtils.removeElement);
  const cards = DomUtils.findAll((node) => hasClass(node, "opportunity-guide-entry"), document);
  // "More coming soon" is present even alongside listings, so it cannot prove an empty result.
  if (!cards.length) throw new Error("artwork_archive_empty_guide");
  const entries = cards.map((card): RoundupEntry => {
    const titles = DomUtils.getElementsByTagName("h2", card);
    if (titles.length !== 1) throw new Error("artwork_archive_entry_title");
    const titleNode = titles[0]!;
    const badges = DomUtils.findAll((node) => hasClass(node, "label"), titleNode);
    const section = normalized(badges.map((node) => DomUtils.innerText(node)).join(" "));
    badges.forEach(DomUtils.removeElement);
    const title = normalized(blockText(titleNode));
    if (!title || title.length > 240) throw new Error("artwork_archive_entry_title");
    const info = DomUtils.findAll((node) => hasClass(node, "opportunity-info-list"), card);
    if (!info.length || !info.some((node) => /Submission Deadline:/i.test(blockText(node)))) {
      throw new Error("artwork_archive_entry_details");
    }
    const urls = [...new Set(DomUtils.getElementsByTagName("a", card).flatMap((link) => {
      if (hasClass(link, "js-opportunity-add-to-schedule")) return [];
      const href = link.attribs.href ?? "";
      if (!href || href.startsWith("#")) return [];
      try {
        const url = canonicalizeUrl(new URL(href, ARTWORK_ARCHIVE_GUIDE).toString());
        return url && isSafePublicUrl(url) && !/(^|\.)artworkarchive\.com$/.test(new URL(url).hostname) ? [url] : [];
      } catch { return []; }
    }))];
    // Keep absolute deadline metadata, excluding the changing countdown and account actions from identity.
    for (const node of DomUtils.findAll((node) => hasClass(node, "opportunity-date")
      || hasClass(node, "external-opportunity-links") || hasClass(node, "js-opportunity-add-to-schedule"), card)) {
      DomUtils.removeElement(node);
    }
    const text = normalized(`${blockText(card)} Type: ${section || "(unspecified)"}`);
    if (text.length > 60_000 || urls.length > 30) throw new Error("artwork_archive_entry_size_limit");
    const requiresReview = /\b(?:residencies|fellowships|grants|programs)\b/i.test(title)
      || /\b(?:residency|grant|fellowship|prize|award|program)\b.*(?:\+|\band\b|&).*\b(?:residency|grant|fellowship|prize|award|program)\b/i.test(title);
    return { title, section, text, urls: urls.sort(), ambiguousUrls: [], requiresReview };
  });
  return { entries, lastPage };
}
