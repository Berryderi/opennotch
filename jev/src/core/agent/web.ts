// search_web's rules (brief more-tools item 1, 2026-11-25): the one address it may open, and whether it waits for
// "confirm". A search is Google's results page for the words; a site is https:// and a bare domain, nothing the model
// could hide text in (no user part, port, path, query or fragment). Like typing (typedTextFromUtterance), it goes
// ahead on its own only with words the owner said in this request: words read from a screen or a file, or made up,
// go into an address only after "confirm". Pure: the glue opens the address in Chrome.
import { normalise, typedPlaceholder, typedTextFromUtterance } from "../control/text";

/** Longer than any spoken search; a longer one is text from somewhere else. */
export const MAX_QUERY_CHARS = 200;
const GOOGLE_SEARCH = "https://www.google.com/search?q=";
/** Whole domain and one label, as DNS allows (RFC 1035). */
const MAX_DOMAIN_CHARS = 253;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** A top-level domain is letters only, so an IP address ("1.2.3.4") is never a site. */
const TLD = /^[a-z]{2,24}$/;
/** "go to youtube": a name with no dot is that name's .com. */
const DEFAULT_TLD = "com";
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** siteSearch: query and site together (searchTarget only; webTarget and so the confirm rule never return it). */
export type WebTarget = { ok: true; kind: "search" | "site" | "siteSearch"; url: string } | { ok: false; reason: string };
/** Sites searched on their own results page; any other site goes through Google's site: search. */
const SITE_SEARCH: Readonly<Record<string, { name: string; url: string }>> = {
  "youtube.com": { name: "YouTube", url: "https://www.youtube.com/results?search_query=" },
};
const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** The bare domain a site argument names (lower case, ".com" added to a lone name), or null when it is not one. */
export function siteDomain(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  const domain = lower.includes(".") ? lower : `${lower}.${DEFAULT_TLD}`;
  if (domain.length > MAX_DOMAIN_CHARS) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  return TLD.test(labels.at(-1)!) ? domain : null;
}

/** The address a search_web call opens, from its checked arguments. */
export function webTarget(args: Record<string, unknown>): WebTarget {
  const hasQuery = args.query !== undefined;
  const hasSite = args.site !== undefined;
  if (hasQuery === hasSite) return no('search_web takes either "query" (words to search for) or "site" (like youtube.com), not both.');
  if (hasSite) {
    const domain = siteDomain(args.site);
    if (domain === null) return no('"site" is a bare address like youtube.com: letters, digits, dots and hyphens, no https://, path or port.');
    return { ok: true, kind: "site", url: `https://${domain}` };
  }
  const query = typeof args.query === "string" ? args.query.trim() : "";
  if (query === "") return no("Give the words to search for.");
  if (query.length > MAX_QUERY_CHARS) return no(`A search is at most ${MAX_QUERY_CHARS} characters.`);
  if (CONTROL.test(query)) return no("A search can't hold line breaks or control characters.");
  return { ok: true, kind: "search", url: `${GOOGLE_SEARCH}${encodeURIComponent(query)}` };
}

/**
 * The address the search_web runner opens (eval 2026-11-29, w-yt-lofi: "search youtube for lofi beats"): query and
 * site together search that site, each half under webTarget's own rules; one of them alone is webTarget. Such a call
 * always waits for confirm, since webNeedsConfirm still sees two arguments and fails closed.
 */
export function searchTarget(args: Record<string, unknown>): WebTarget {
  if (args.query === undefined || args.site === undefined) return webTarget(args);
  const site = webTarget({ site: args.site });
  if (!site.ok) return site;
  const words = webTarget({ query: args.query });
  if (!words.ok) return words;
  const domain = siteDomain(args.site)!.replace(/^www\./, "");
  const query = String(args.query).trim();
  const own = SITE_SEARCH[domain];
  return { ok: true, kind: "siteSearch", url: own ? `${own.url}${encodeURIComponent(query)}` : `${GOOGLE_SEARCH}${encodeURIComponent(`site:${domain} ${query}`)}` };
}

/** The model's result line after the address opened in `where` ("Chrome", "Chrome (Work)"). */
export function searchDoneText(target: Extract<WebTarget, { ok: true }>, args: Record<string, unknown>, where: string): string {
  const query = String(args.query).trim();
  if (target.kind === "search") return `Opened a Google search for “${query}” in ${where}.`;
  if (target.kind === "siteSearch") return `Opened a ${siteDomain(args.site)!.replace(/^www\./, "")} search for “${query}” in ${where}.`;
  return `Opened ${target.url} in ${where}.`;
}

/** Who gets a site search's words: the site itself when it has its own results page, else Google. */
export function siteSearchGoesTo(site: unknown): string {
  const domain = siteDomain(site)?.replace(/^www\./, "");
  return (domain !== undefined && SITE_SEARCH[domain]?.name) || "Google";
}

/**
 * True unless every word going into the address is one the owner said in this request (`say`): a search's words in
 * the order said, or each part of a site's domain ("www" and a .com ending may go unsaid). Fails closed.
 */
export function webNeedsConfirm(args: Record<string, unknown>, say: string): boolean {
  const target = webTarget(args);
  if (!target.ok) return true;
  if (target.kind === "search") {
    const query = String(args.query).trim();
    return !typedTextFromUtterance(query, say) || typedPlaceholder(query);
  }
  const domain = siteDomain(args.site)!;
  const heard = new Set(normalise(say).split(" "));
  if (heard.has(domain)) return false;
  const labels = domain.split(".");
  const names = labels.slice(0, -1).filter((l) => l !== "www");
  // The ending too (security review of af4aaa3): "go to paypal" must not open paypal.co. Only the .com a bare name gets
  // goes unsaid.
  const ending = labels.at(-1)!;
  return !names.every((name) => heard.has(name)) || (ending !== DEFAULT_TLD && !heard.has(ending));
}
