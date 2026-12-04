import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { lookup as lookupCallback } from "node:dns";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { isIP } from "node:net";
import { validateStructuredData, type SeoIssue } from "@contracts/advanced-seo";

const MAX_REDIRECTS = 5;
const DEFAULT_PAGE_BYTES = 1_000_000;
const DEFAULT_TOTAL_BYTES = 10_000_000;

export type CrawlBudget = {
  maxPages: number;
  maxDepth?: number;
  timeoutMs?: number;
  maxPageBytes?: number;
  maxTotalBytes?: number;
};

export type CrawledPage = {
  url: string;
  finalUrl: string;
  depth: number;
  httpStatus: number | null;
  responseMs: number;
  bytesRead: number;
  title: string;
  metaDescription: string;
  canonical: string | null;
  robots: string;
  language: string | null;
  rawSha256: string | null;
  links: string[];
  headings: string[];
  hreflang: Array<{ locale: string; url: string }>;
  images: Array<{ source: string; alt: string }>;
  structuredData: ReturnType<typeof validateStructuredData>;
  generatedJsonLd: Record<string, unknown>;
  redirectChain: string[];
  contentText: string;
  issues: SeoIssue[];
};

export type CrawlResult = {
  pages: CrawledPage[];
  issues: SeoIssue[];
  robots: { url: string; status: number | null; content: string; sitemaps: string[]; error?: string };
  sitemaps: Array<{ url: string; status: number | null; urls: string[]; error?: string }>;
  bytesRead: number;
  truncated: boolean;
};

export function blockedAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0]!;
  if (normalized === "::1" || normalized === "::" || normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (normalized.startsWith("::ffff:")) return blockedAddress(normalized.slice(7));
  const parts = normalized.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b! >= 64 && b! <= 127)
    || (a === 169 && b === 254) || (a === 172 && b! >= 16 && b! <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
    || a! >= 224;
}

export async function assertPublicHttpUrl(value: string): Promise<URL> {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Enter a valid absolute HTTP or HTTPS URL"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP and HTTPS URLs are supported");
  if (url.username || url.password) throw new Error("URLs containing credentials are not allowed");
  if (url.port && !["80", "443"].includes(url.port)) throw new Error("Only standard HTTP and HTTPS ports are allowed");
  if (["localhost", "localhost.localdomain"].includes(url.hostname.toLowerCase()) || url.hostname.endsWith(".local")) throw new Error("Local network hostnames are not allowed");
  url.hash = "";
  const addresses = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => blockedAddress(address))) throw new Error("The URL resolves to a private, local, reserved or otherwise disallowed network address");
  return url;
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    await response.body?.cancel();
    throw new Error(`Response exceeds the ${maxBytes}-byte crawl limit`);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Response exceeds the ${maxBytes}-byte crawl limit`);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(merged);
}

// The address check happens again inside the socket's own DNS lookup, so the connection can only go to an address
// that was just verified. Checking a URL and then letting fetch() resolve it a second time leaves a DNS-rebinding
// window (a hostname that answers with a public IP for the check and a private one for the connection).
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookupCallback(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const list = addresses as unknown as { address: string; family: number }[];
    const blocked = list.find(({ address }) => blockedAddress(address));
    if (!list.length || blocked) {
      const refused = Object.assign(new Error(`Refused to connect to a private, local or reserved address (${hostname})`), { code: "EADDRBLOCKED" });
      return callback(refused, "", 4);
    }
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

function guardedGet(url: string, headers: Record<string, string>, timeoutMs: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const client = target.protocol === "https:" ? https : http;
    const request = client.request(target, { method: "GET", headers: { ...headers, "accept-encoding": "identity" }, lookup: guardedLookup }, (incoming) => {
      clearTimeout(timer);
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) value.forEach((item) => responseHeaders.append(name, item));
        else responseHeaders.set(name, String(value));
      }
      const status = incoming.statusCode ?? 502;
      const body = [204, 205, 304].includes(status) ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
      if (!body) incoming.resume();
      resolve(new Response(body, { status, headers: responseHeaders }));
    });
    const timer = setTimeout(() => request.destroy(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
    request.on("error", (error) => { clearTimeout(timer); reject(error); });
    request.end();
  });
}

export async function fetchPublicResource(input: { url: string; timeoutMs?: number; maxBytes?: number; accept?: string }) {
  let current = (await assertPublicHttpUrl(input.url)).toString();
  const redirectChain: string[] = [];
  const started = Date.now();
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    let response: Response;
    try {
      response = await guardedGet(current, {
        accept: input.accept ?? "text/html,application/xhtml+xml,application/xml,text/xml,text/plain",
        "user-agent": "MarketingEngineTechnicalAudit/1.0",
      }, input.timeoutMs ?? 12_000);
    } catch (error) {
      throw new Error(`The authorized page could not be fetched: ${error instanceof Error ? error.message : "network error"}`);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error(`HTTP ${response.status} redirect has no Location header`);
      redirectChain.push(current);
      if (redirects === MAX_REDIRECTS) throw new Error("Redirect limit exceeded");
      current = (await assertPublicHttpUrl(new URL(location, current).toString())).toString();
      continue;
    }
    const body = await readBounded(response, input.maxBytes ?? DEFAULT_PAGE_BYTES);
    return { response, body, finalUrl: current, redirectChain, responseMs: Date.now() - started };
  }
  throw new Error("Redirect limit exceeded");
}

function attributes(fragment: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of fragment.matchAll(/([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    result[match[1]!.toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return result;
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, code: string) => {
    if (code[0] === "#") {
      const radix = code[1]?.toLowerCase() === "x" ? 16 : 10;
      const number = Number.parseInt(code.slice(radix === 16 ? 2 : 1), radix);
      return Number.isFinite(number) ? String.fromCodePoint(number) : entity;
    }
    return named[code.toLowerCase()] ?? entity;
  });
}

function textContent(html: string): string {
  return decodeEntities(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function absoluteLinks(html: string, pageUrl: string, attribute: "href" | "src"): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(new RegExp(`<(?:a|link|img|script)\\b[^>]*\\b${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))[^>]*>`, "gi"))) {
    try { links.push(new URL(decodeEntities(match[1] ?? match[2] ?? match[3] ?? ""), pageUrl).toString()); } catch { /* malformed links are surfaced separately when needed */ }
  }
  return links;
}

function sameOrigin(url: string, origin: string): boolean {
  try { return new URL(url).origin === origin; } catch { return false; }
}

function parseRobots(content: string): { disallow: string[]; sitemaps: string[] } {
  let applies = false;
  const disallow: string[] = [];
  const sitemaps: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (field === "user-agent") applies = value === "*" || value.toLowerCase().includes("marketingenginetechnicalaudit");
    else if (field === "sitemap" && value) sitemaps.push(value);
    else if (field === "disallow" && applies && value) disallow.push(value);
  }
  return { disallow, sitemaps };
}

function robotsBlocked(url: string, disallow: string[]): boolean {
  const path = new URL(url).pathname;
  return disallow.some((rule) => {
    if (!rule) return false;
    const normalized = rule.replace(/^\^/, "").replace(/\$$/, "").replace(/^\*/, "");
    return normalized.includes("*") ? path.startsWith(normalized.split("*")[0]!) : path.startsWith(normalized);
  });
}

export function analyzeHtmlPage(url: string, finalUrl: string, depth: number, status: number, responseMs: number, html: string, redirectChain: string[]): CrawledPage {
  const issues: SeoIssue[] = [];
  const title = decodeEntities(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? "");
  const metaDescription = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) => attributes(match[0])).find((item) => item.name?.toLowerCase() === "description")?.content?.trim() ?? "";
  const robots = [...html.matchAll(/<meta\b[^>]*>/gi)].map((match) => attributes(match[0])).find((item) => item.name?.toLowerCase() === "robots")?.content?.trim() ?? "";
  const canonicalElement = [...html.matchAll(/<link\b[^>]*>/gi)].map((match) => attributes(match[0])).find((item) => item.rel?.toLowerCase().split(/\s+/).includes("canonical"));
  let canonical: string | null = null;
  if (canonicalElement?.href) {
    try { canonical = new URL(canonicalElement.href, finalUrl).toString(); } catch { issues.push({ code: "canonical_invalid", severity: "warning", url, message: "The canonical URL is invalid.", evidence: { canonical: canonicalElement.href } }); }
  }
  const language = html.match(/<html\b[^>]*>/i) ? attributes(html.match(/<html\b[^>]*>/i)![0]).lang ?? null : null;
  const headings = [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((match) => textContent(match[2]!)).filter(Boolean);
  const hreflang = [...html.matchAll(/<link\b[^>]*>/gi)].map((match) => attributes(match[0])).filter((item) => item.rel?.toLowerCase().includes("alternate") && item.hreflang && item.href).map((item) => {
    try { return { locale: item.hreflang!, url: new URL(item.href!, finalUrl).toString() }; }
    catch { return { locale: item.hreflang!, url: item.href! }; }
  });
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map((match) => attributes(match[0])).map((item) => ({ source: item.src ?? "", alt: item.alt ?? "" }));
  const jsonLd: unknown[] = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { jsonLd.push(JSON.parse(match[1]!.trim())); }
    catch { issues.push({ code: "structured_data_invalid_json", severity: "warning", url, message: "A JSON-LD block contains invalid JSON." }); }
  }
  const structuredData = validateStructuredData(jsonLd, url);
  issues.push(...structuredData.issues);
  if (!title) issues.push({ code: "title_missing", severity: "warning", url, message: "The page has no non-empty title." });
  else if (title.length > 65) issues.push({ code: "title_length", severity: "info", url, message: `The title is ${title.length} characters; review search-result truncation rather than treating this as a ranking rule.` });
  if (!metaDescription) issues.push({ code: "meta_description_missing", severity: "info", url, message: "The page has no meta description. Search engines may still choose another snippet." });
  if (!canonical) issues.push({ code: "canonical_missing", severity: "warning", url, message: "The page has no canonical link." });
  else if (new URL(canonical).origin !== new URL(finalUrl).origin) issues.push({ code: "canonical_cross_origin", severity: "info", url, message: "The canonical points to another origin; confirm this is deliberate.", evidence: { canonical } });
  if (finalUrl !== url) issues.push({ code: "redirect_observed", severity: "info", url, message: `The URL resolved through ${redirectChain.length} redirect(s).`, evidence: { redirectChain, finalUrl } });
  if (robots.toLowerCase().includes("noindex")) issues.push({ code: "page_noindex", severity: "warning", url, message: "The page declares noindex. Crawling evidence does not override this directive." });
  if (!language) issues.push({ code: "language_missing", severity: "info", url, message: "The html element has no lang attribute." });
  const h1Count = (html.match(/<h1\b[^>]*>/gi) ?? []).length;
  if (h1Count === 0) issues.push({ code: "h1_missing", severity: "info", url, message: "No H1 was found in the raw HTML. Check rendered content if the site depends on JavaScript." });
  if (h1Count > 1) issues.push({ code: "multiple_h1", severity: "info", url, message: `${h1Count} H1 elements were found; confirm the heading hierarchy is understandable.` });
  const missingAlt = images.filter((image) => !image.alt.trim()).length;
  if (missingAlt) issues.push({ code: "image_alt_missing", severity: "info", url, message: `${missingAlt} image(s) have missing or empty alt attributes. Empty alt can be correct for decorative images.`, evidence: { missingAlt } });
  const links = absoluteLinks(html, finalUrl, "href");
  const generatedJsonLd = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url: finalUrl,
    ...(title ? { name: title } : {}),
    ...(metaDescription ? { description: metaDescription } : {}),
    ...(language ? { inLanguage: language } : {}),
  };
  return {
    url, finalUrl, depth, httpStatus: status, responseMs, bytesRead: new TextEncoder().encode(html).byteLength,
    title, metaDescription, canonical, robots, language,
    rawSha256: createHash("sha256").update(html).digest("hex"), links, headings, hreflang, images,
    structuredData, generatedJsonLd, redirectChain, contentText: textContent(html).slice(0, 20_000), issues,
  };
}

export async function crawlAuthorizedSite(baseUrl: string, budget: CrawlBudget): Promise<CrawlResult> {
  const root = await assertPublicHttpUrl(baseUrl);
  const maxDepth = Math.min(3, budget.maxDepth ?? 2);
  const maxTotalBytes = budget.maxTotalBytes ?? DEFAULT_TOTAL_BYTES;
  const origin = root.origin;
  const queue: Array<{ url: string; depth: number }> = [{ url: root.toString(), depth: 0 }];
  const visited = new Set<string>();
  const pages: CrawledPage[] = [];
  const issues: SeoIssue[] = [];
  let bytesRead = 0;
  let truncated = false;
  const robotsResult: CrawlResult["robots"] = { url: `${origin}/robots.txt`, status: null, content: "", sitemaps: [] };
  try {
    const result = await fetchPublicResource({ url: robotsResult.url, maxBytes: 500_000, accept: "text/plain", timeoutMs: budget.timeoutMs });
    robotsResult.status = result.response.status;
    robotsResult.content = result.response.ok ? result.body.slice(0, 100_000) : "";
    robotsResult.sitemaps = parseRobots(robotsResult.content).sitemaps.slice(0, 10);
  } catch (error) { robotsResult.error = error instanceof Error ? error.message : "robots.txt could not be fetched"; }

  while (queue.length && pages.length < budget.maxPages && bytesRead < maxTotalBytes) {
    const next = queue.shift()!;
    const normalized = new URL(next.url).toString();
    if (visited.has(normalized)) continue;
    visited.add(normalized);
    if (robotsBlocked(normalized, parseRobots(robotsResult.content).disallow)) {
      issues.push({ code: "robots_disallows_audit", severity: "info", url: normalized, message: "robots.txt disallows this audit user agent; the page was not fetched." });
      continue;
    }
    try {
      const result = await fetchPublicResource({ url: normalized, timeoutMs: budget.timeoutMs, maxBytes: Math.min(budget.maxPageBytes ?? DEFAULT_PAGE_BYTES, maxTotalBytes - bytesRead) });
      bytesRead += new TextEncoder().encode(result.body).byteLength;
      const contentType = result.response.headers.get("content-type") ?? "";
      if (!result.response.ok) {
        issues.push({ code: "http_error", severity: result.response.status >= 500 ? "critical" : "warning", url: normalized, message: `The page returned HTTP ${result.response.status}.`, evidence: { finalUrl: result.finalUrl } });
        continue;
      }
      if (!contentType.includes("html")) continue;
      const page = analyzeHtmlPage(normalized, result.finalUrl, next.depth, result.response.status, result.responseMs, result.body, result.redirectChain);
      pages.push(page);
      issues.push(...page.issues);
      if (next.depth < maxDepth) {
        const candidates = [...new Set(page.links)].filter((link) => sameOrigin(link, origin) && !/\.(?:jpg|jpeg|png|gif|webp|svg|pdf|zip|mp4|webm)(?:$|\?)/i.test(link));
        for (const candidate of candidates) {
          const parsed = new URL(candidate);
          parsed.hash = "";
          if (!visited.has(parsed.toString())) queue.push({ url: parsed.toString(), depth: next.depth + 1 });
        }
      }
    } catch (error) {
      issues.push({ code: "fetch_failed", severity: "warning", url: normalized, message: error instanceof Error ? error.message : "Page fetch failed" });
    }
  }
  if (queue.length || bytesRead >= maxTotalBytes) truncated = true;

  const sitemapUrls = [...new Set([...(robotsResult.sitemaps.length ? robotsResult.sitemaps : [`${origin}/sitemap.xml`])])].slice(0, 10);
  const sitemaps: CrawlResult["sitemaps"] = [];
  for (const sitemapUrl of sitemapUrls) {
    try {
      if (!sameOrigin(sitemapUrl, origin)) throw new Error("Cross-origin sitemap retrieval was skipped");
      const result = await fetchPublicResource({ url: sitemapUrl, maxBytes: 2_000_000, accept: "application/xml,text/xml", timeoutMs: budget.timeoutMs });
      const urls = result.response.ok ? [...result.body.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)].map((match) => decodeEntities(match[1]!)).slice(0, 50_000) : [];
      sitemaps.push({ url: sitemapUrl, status: result.response.status, urls });
      if (result.response.ok && urls.length === 0) issues.push({ code: "sitemap_no_urls", severity: "warning", url: sitemapUrl, message: "The sitemap returned successfully but no <loc> entries were parsed." });
      for (const url of urls.filter((item) => sameOrigin(item, origin))) {
        if (robotsBlocked(url, parseRobots(robotsResult.content).disallow)) issues.push({ code: "sitemap_robots_conflict", severity: "warning", url, message: "A sitemap URL is disallowed by the parsed robots.txt rules." });
        if (!pages.some((page) => page.finalUrl === url || page.url === url)) issues.push({ code: "sitemap_not_crawled", severity: "info", url, message: "This sitemap URL was not reached within the bounded crawl. This is not a broken-link or indexing finding." });
      }
    } catch (error) {
      sitemaps.push({ url: sitemapUrl, status: null, urls: [], error: error instanceof Error ? error.message : "Sitemap fetch failed" });
      issues.push({ code: "sitemap_unavailable", severity: "info", url: sitemapUrl, message: "The sitemap could not be retrieved or parsed; no sitemap validity claim is made." });
    }
  }

  const titleGroups = new Map<string, string[]>();
  const descriptionGroups = new Map<string, string[]>();
  for (const page of pages) {
    if (page.title) titleGroups.set(page.title, [...(titleGroups.get(page.title) ?? []), page.finalUrl]);
    if (page.metaDescription) descriptionGroups.set(page.metaDescription, [...(descriptionGroups.get(page.metaDescription) ?? []), page.finalUrl]);
    for (const link of page.hreflang) {
      const target = pages.find((candidate) => candidate.finalUrl === link.url);
      if (target && !target.hreflang.some((candidate) => candidate.url === page.finalUrl)) issues.push({ code: "hreflang_return_missing", severity: "warning", url: page.finalUrl, message: `The crawled hreflang target ${link.url} has no observed return link to this page.`, evidence: { target: link.url, locale: link.locale } });
    }
    for (const link of page.links.filter((item) => sameOrigin(item, origin))) {
      const failed = issues.find((issue) => issue.url === link && ["http_error", "fetch_failed"].includes(issue.code));
      if (failed) issues.push({ code: "broken_internal_link", severity: "critical", url: page.finalUrl, message: `An internal link targets a URL that failed during this crawl: ${link}`, evidence: { target: link } });
    }
  }
  for (const [title, urls] of titleGroups) if (urls.length > 1) issues.push({ code: "duplicate_title", severity: "warning", url: urls[0]!, message: `${urls.length} crawled pages share a title.`, evidence: { title, urls } });
  for (const [description, urls] of descriptionGroups) if (urls.length > 1) issues.push({ code: "duplicate_meta_description", severity: "info", url: urls[0]!, message: `${urls.length} crawled pages share a meta description.`, evidence: { description, urls } });
  return { pages, issues, robots: robotsResult, sitemaps, bytesRead, truncated };
}

export function compareRenderedHtml(rawHtml: string, renderedHtml: string, url: string) {
  const rawText = textContent(rawHtml);
  const renderedText = textContent(renderedHtml);
  const rawTokens = new Set(rawText.toLowerCase().split(/\s+/).filter((token) => token.length > 3));
  const renderedTokens = new Set(renderedText.toLowerCase().split(/\s+/).filter((token) => token.length > 3));
  const intersection = [...rawTokens].filter((token) => renderedTokens.has(token)).length;
  const union = new Set([...rawTokens, ...renderedTokens]).size;
  const rawHeadings = [...rawHtml.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((match) => textContent(match[1]!));
  const renderedHeadings = [...renderedHtml.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((match) => textContent(match[1]!));
  const missingHeadings = renderedHeadings.filter((heading) => !rawHeadings.includes(heading));
  const renderedOnlyWords = Math.max(0, renderedText.length - rawText.length);
  const issues: SeoIssue[] = [];
  if (missingHeadings.length) issues.push({ code: "rendered_headings_missing_from_raw", severity: "warning", url, message: `${missingHeadings.length} rendered heading(s) are absent from the raw HTML. Search-engine rendering may be required to discover them.`, evidence: { headings: missingHeadings.slice(0, 20) } });
  if (rawText.length > 200 && renderedOnlyWords > rawText.length * 0.5) issues.push({ code: "rendered_content_difference", severity: "warning", url, message: "The rendered text is substantially larger than the raw text. Review whether primary content and links depend on client-side JavaScript.", evidence: { rawCharacters: rawText.length, renderedCharacters: renderedText.length } });
  return {
    rawSha256: createHash("sha256").update(rawHtml).digest("hex"),
    renderedSha256: createHash("sha256").update(renderedHtml).digest("hex"),
    tokenSimilarity: union > 0 ? intersection / union : null,
    rawCharacters: rawText.length,
    renderedCharacters: renderedText.length,
    renderedOnlyHeadings: missingHeadings.slice(0, 50),
    issues,
    limitation: "One renderer observation is not proof of how every search engine renders or indexes the page.",
  };
}

const crawlerPatterns: Array<{ name: string; family: "search" | "ai" | "other"; pattern: RegExp }> = [
  { name: "Googlebot", family: "search", pattern: /Googlebot/i },
  { name: "Bingbot", family: "search", pattern: /bingbot/i },
  { name: "GPTBot", family: "ai", pattern: /GPTBot/i },
  { name: "OAI-SearchBot", family: "ai", pattern: /OAI-SearchBot/i },
  { name: "ChatGPT-User", family: "ai", pattern: /ChatGPT-User/i },
  { name: "ClaudeBot", family: "ai", pattern: /ClaudeBot/i },
  { name: "PerplexityBot", family: "ai", pattern: /PerplexityBot/i },
  { name: "Google-Extended", family: "ai", pattern: /Google-Extended/i },
  { name: "CCBot", family: "ai", pattern: /CCBot/i },
];

/** Parses bounded combined/nginx-style logs. Counts observations only; it does not infer model training or answer citations. */
export function analyzeCrawlerLogs(lines: string[]) {
  if (lines.length > 5_000) throw new Error("Log imports are limited to 5,000 lines per evidence batch");
  const observations: Array<{ crawler: string; family: "search" | "ai" | "other"; path: string; status: number }> = [];
  let parsedLines = 0;
  for (const line of lines) {
    const match = line.match(/^\S+\s+\S+\s+\S+\s+\[[^\]]+\]\s+"([A-Z]+)\s+([^\s]+)\s+[^"]+"\s+(\d{3})\s+\S+(?:\s+"[^"]*"\s+"([^"]*)")?/);
    if (!match) continue;
    parsedLines += 1;
    const userAgent = match[4] ?? "";
    const crawler = crawlerPatterns.find((candidate) => candidate.pattern.test(userAgent));
    if (!crawler) continue;
    observations.push({ crawler: crawler.name, family: crawler.family, path: match[2]!, status: Number(match[3]) });
  }
  const summarize = (family: "search" | "ai") => {
    const rows = observations.filter((row) => row.family === family);
    const byCrawler = Object.fromEntries([...new Set(rows.map((row) => row.crawler))].map((crawler) => [crawler, rows.filter((row) => row.crawler === crawler).length]));
    const byStatus = Object.fromEntries([...new Set(rows.map((row) => row.status))].sort().map((status) => [status, rows.filter((row) => row.status === status).length]));
    const topPaths = Object.entries(rows.reduce<Record<string, number>>((counts, row) => ({ ...counts, [row.path]: (counts[row.path] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).slice(0, 25);
    return { requests: rows.length, byCrawler, byStatus, topPaths };
  };
  return { suppliedLines: lines.length, parsedLines, matchedRequests: observations.length, search: summarize("search"), ai: summarize("ai"), limitation: "Imported server-log observations only. AI crawler hits do not establish training usage, answer inclusion, referral traffic or citations." };
}
