// src/extractors/metadata-extractor.ts

import type { ContentMetadata } from "../types.js";
import { parseDocumentHtml } from "../utils/html-dom.js";

/**
 * Extract metadata from HTML
 */
export function extractMetadata(
  html: string,
  baseUrl?: string,
): ContentMetadata {
  const document = parseDocumentHtml(html);

  return {
    title: extractTitle(document),
    author: extractAuthor(document),
    excerpt: extractExcerpt(document),
    siteName: extractSiteName(document),
    publishedTime: extractPublishedTime(document),
    language: extractLanguage(document),
    canonicalUrl: extractCanonicalUrl(document, baseUrl),
    // wordCount and readingTime are now calculated from final markdown
  };
}

type ParsedDocument = ReturnType<typeof parseDocumentHtml>;

function metaContent(
  document: ParsedDocument,
  selector: string,
): string | undefined {
  const value = document.querySelector(selector)?.getAttribute("content");
  return value || undefined;
}

function extractTitle(document: ParsedDocument): string | undefined {
  // Try Open Graph
  const ogTitle = metaContent(document, 'meta[property="og:title"]');
  if (ogTitle) return ogTitle;

  // Try Twitter
  const twitterTitle = metaContent(document, 'meta[name="twitter:title"]');
  if (twitterTitle) return twitterTitle;

  // Try regular title tag — use .first() to avoid concatenating multiple title tags
  // (some pages have multiple <title> elements e.g. MDN has 4)
  const titleTag = document.querySelector("title")?.textContent;
  if (titleTag) return titleTag.trim();

  // Try first h1
  const h1 = document.querySelector("h1")?.textContent;
  if (h1) return h1.trim();

  return undefined;
}

function extractAuthor(document: ParsedDocument): string | undefined {
  // Try meta author tag
  const metaAuthor = metaContent(document, 'meta[name="author"]');
  if (metaAuthor) return metaAuthor;

  // Try article:author
  const articleAuthor = metaContent(
    document,
    'meta[property="article:author"]',
  );
  if (articleAuthor) return articleAuthor;

  // Try rel="author"
  const relAuthor = document
    .querySelector('[rel="author"]')
    ?.textContent?.trim();
  if (relAuthor) return relAuthor;

  // Try common class names
  const byline = document
    .querySelector(".author, .byline, .author-name")
    ?.textContent?.trim();
  if (byline) return byline;

  return undefined;
}

function extractExcerpt(document: ParsedDocument): string | undefined {
  // Try Open Graph
  const ogDesc = metaContent(document, 'meta[property="og:description"]');
  if (ogDesc) return ogDesc;

  // Try meta description
  const metaDesc = metaContent(document, 'meta[name="description"]');
  if (metaDesc) return metaDesc;

  // Try Twitter
  const twitterDesc = metaContent(document, 'meta[name="twitter:description"]');
  if (twitterDesc) return twitterDesc;

  return undefined;
}

function extractSiteName(document: ParsedDocument): string | undefined {
  // Try Open Graph
  const ogSite = metaContent(document, 'meta[property="og:site_name"]');
  if (ogSite) return ogSite;

  // Try application name
  const appName = metaContent(document, 'meta[name="application-name"]');
  if (appName) return appName;

  return undefined;
}

function extractPublishedTime(document: ParsedDocument): string | undefined {
  // Try article:published_time
  const articleTime = metaContent(
    document,
    'meta[property="article:published_time"]',
  );
  if (articleTime) return articleTime;

  // Try time element with datetime
  const timeEl = document
    .querySelector("time[datetime]")
    ?.getAttribute("datetime");
  if (timeEl) return timeEl;

  // Try datePublished
  const datePublished = document
    .querySelector('[itemprop="datePublished"]')
    ?.getAttribute("content");
  if (datePublished) return datePublished;

  return undefined;
}

function extractLanguage(document: ParsedDocument): string | undefined {
  // Try html lang attribute
  const htmlLang = document.querySelector("html")?.getAttribute("lang");
  if (htmlLang) return htmlLang;

  // Try meta content-language
  const metaLang = metaContent(document, 'meta[http-equiv="content-language"]');
  if (metaLang) return metaLang;

  return undefined;
}

function extractCanonicalUrl(
  document: ParsedDocument,
  baseUrl?: string,
): string | undefined {
  // Try link rel="canonical"
  const canonical = document
    .querySelector('link[rel="canonical"]')
    ?.getAttribute("href");
  if (canonical) {
    if (canonical.startsWith("http")) return canonical;
    if (baseUrl) {
      try {
        return new URL(canonical, baseUrl).href;
      } catch {
        // Ignore invalid URLs
      }
    }
    return canonical;
  }

  // Try Open Graph URL
  const ogUrl = metaContent(document, 'meta[property="og:url"]');
  if (ogUrl) return ogUrl;

  return baseUrl;
}
