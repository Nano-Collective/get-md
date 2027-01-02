// src/optimizers/html-cleaner.ts

import { parseHtml } from "../utils/html-dom.js";

interface CleanOptions {
  /** Remove ads, navigation, social media, etc. */
  aggressive?: boolean;
  /** Base URL for resolving relative URLs */
  baseUrl?: string;
}

type ParsedDocument = ReturnType<typeof parseHtml>["document"];

/** Structural elements that must never be removed by content filters. */
const PROTECTED_TAGS = new Set(["html", "head", "body"]);

/**
 * Aggressively clean HTML to remove noise for LLMs
 */
export function cleanHTML(html: string, options: CleanOptions = {}): string {
  const { document, serialize } = parseHtml(html);

  // 1. Remove script and style tags
  removeElements(document, "script, style, noscript");

  // 2. Remove common noise elements BEFORE cleaning attributes
  // This way we can still use class/ID selectors
  if (options.aggressive !== false) {
    removeNoiseElements(document);
  }

  // 3. Remove comments
  if (document.body) {
    removeComments(document.body as unknown as CommentContainer);
  }

  // 4. Resolve relative URLs (do this before cleaning attributes so we still have src/href)
  if (options.baseUrl) {
    resolveRelativeUrls(document, options.baseUrl);
  }

  // 5. Clean attributes (keep only essential ones)
  // Do this AFTER removing noise so our selectors still work
  cleanAttributes(document);

  // 6. Remove empty elements (do this last after everything else is cleaned)
  removeEmptyElements(document);

  return serialize();
}

interface CommentContainer {
  nodeType?: number;
  childNodes: ArrayLike<CommentContainer>;
}

function removeComments(node: CommentContainer): void {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 8) {
      (child as unknown as { remove: () => void }).remove();
    } else {
      removeComments(child);
    }
  }
}

function removeElements(document: ParsedDocument, selector: string): void {
  for (const element of document.querySelectorAll(selector)) {
    element.remove();
  }
}

function removeNoiseElements(document: ParsedDocument): void {
  // Remove by ARIA role attribute
  removeElements(
    document,
    [
      '[role="navigation"]',
      '[role="banner"]',
      '[role="complementary"]',
      '[role="contentinfo"]',
      '[role="search"]',
    ].join(","),
  );

  // Remove by common class/id patterns.
  // These target site-level chrome (nav, sidebars, ads, modals, cookie notices,
  // comment sections, social widgets) while being conservative about
  // removing <header>/<footer> elements since many sites put primary page
  // titles and important content inside them.
  const noiseSelectors = [
    // Navigation elements — targeted selectors only.
    // We avoid bare "nav" / "header" / "footer" because many sites place
    // primary page titles and article metadata inside them.
    // But "nav.navbar" is unambiguously site-level navigation.
    "nav.navbar",
    "div.navbar",
    'div[role="navigation"]',
    "#navigation",
    "#nav",
    "#menu",

    // Known site / framework chrome IDs and classes.
    // These are general patterns (not site-specific) that match common
    // CMS/framework conventions for site-level chrome.
    "#header",
    "#footer",
    "div.site-header",
    "div.site-footer",
    "div.page-header",
    "div.page-footer",

    // Sidebars — these are almost never primary content
    "aside",
    "div.sidebar",
    'div[role="complementary"]',
    "#sidebar",

    // Breadcrumbs
    '[class*="breadcrumb"]',
    "nav.breadcrumb",
    ".breadcrumbs-bar",
    ".breadcrumbs",

    // Ads
    ".ad",
    ".ads",
    ".advertisement",
    ".advert",
    '[id*="ad-"]',
    '[class*="advertisement"]',
    '[class*="-ad-"]',
    '[class*="google-ad"]',

    // Social media
    ".social",
    ".social-share",
    ".share-buttons",
    ".social-media",

    // Comments
    ".comments",
    "#comments",
    ".comment-section",

    // Related/recommendations
    ".related",
    ".recommendations",
    ".suggested",

    // Popups/modals
    ".modal",
    ".popup",
    ".overlay",
    '[role="dialog"]',

    // Cookie notices
    ".cookie-notice",
    ".cookie-banner",
    "#cookie-consent",

    // Newsletter signups
    ".newsletter",
    ".subscribe",
    ".signup-form",
  ];

  removeElements(document, noiseSelectors.join(","));

  // Remove elements with common noise text
  // But ONLY if they are small elements (to avoid removing large content blocks
  // that happen to mention these terms)
  for (const element of document.querySelectorAll("*")) {
    if (PROTECTED_TAGS.has(element.tagName?.toLowerCase() ?? "")) continue;
    const text = element.textContent?.toLowerCase() ?? "";
    const textLength = text.trim().length;

    // Only remove if text is short (< 200 chars) and matches noise patterns
    // This avoids removing entire articles that mention these terms
    if (textLength > 200) continue;

    if (
      text.includes("cookie policy") ||
      text.includes("accept cookies") ||
      text.includes("sign up for") ||
      text.includes("newsletter") ||
      text.includes("follow us")
    ) {
      element.remove();
    }
  }
}

function cleanAttributes(document: ParsedDocument): void {
  // Attributes to preserve
  const keepAttributes = new Set([
    "href",
    "src",
    "alt",
    "title",
    "colspan",
    "rowspan", // For tables
    "align", // For table alignment
  ]);

  for (const element of document.querySelectorAll("*")) {
    const tagName = element.tagName?.toLowerCase();
    for (const attr of Array.from(element.attributes)) {
      const attrName = attr.name;

      // Keep attributes in the keepAttributes set
      if (keepAttributes.has(attrName)) {
        continue;
      }

      if (attrName === "class" && (tagName === "pre" || tagName === "code")) {
        continue;
      }

      // Also preserve data- attributes on pre/code elements and their containers
      // These often contain clean code content (GitHub, GitLab, etc.)
      if (
        attrName.startsWith("data-") &&
        (tagName === "pre" ||
          tagName === "code" ||
          tagName === "div" ||
          tagName === "figure")
      ) {
        continue;
      }

      // Preserve common lazy-loading attributes on <img> tags. Wikipedia,
      // Medium, most modern blog platforms put the real URL in `data-src`
      // (or `data-original` / `data-lazy-src`) and use `src` as a 1×1
      // placeholder. Stripping these would leave the placeholder as the
      // only URL — and would silently break image localization.
      if (
        tagName === "img" &&
        (attrName === "data-src" ||
          attrName === "data-original" ||
          attrName === "data-lazy-src" ||
          attrName === "srcset" ||
          attrName === "data-srcset")
      ) {
        continue;
      }

      // Remove all other attributes
      element.removeAttribute(attrName);
    }
  }
}

function removeEmptyElements(document: ParsedDocument): void {
  // Remove elements that have no text and no important children
  const importantTags = new Set(["img", "br", "hr", "input", "iframe"]);
  const contentTags = new Set([
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "table",
    "blockquote",
    "pre",
    "code",
  ]);

  for (const element of document.querySelectorAll("*")) {
    const tagName = element.tagName?.toLowerCase();

    // Skip important tags and document structure
    if (tagName && importantTags.has(tagName)) continue;
    if (tagName && PROTECTED_TAGS.has(tagName)) continue;

    // Get the text content
    const text = element.textContent?.trim() ?? "";
    const hasImportantChildren = element.querySelector("img, iframe") !== null;
    const hasContentTags =
      element.querySelector(
        "p, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, pre",
      ) !== null;

    // For content-bearing tags (p, h1-h6, etc), remove if they're empty or just junk
    if (tagName && contentTags.has(tagName)) {
      // Remove if completely empty
      if (text.length === 0 && !hasImportantChildren) {
        element.remove();
        continue;
      }

      // Remove if only contains punctuation/whitespace like "|", "-", etc.
      const meaningfulText = text.replace(/[\s|_.:;-]+/g, "");
      if (meaningfulText.length === 0 && !hasImportantChildren) {
        element.remove();
        continue;
      }
    }

    // For container elements (div, section, etc), remove if no text and no important children
    if (!text && !hasImportantChildren && !hasContentTags) {
      element.remove();
    }
  }
}

function resolveRelativeUrls(document: ParsedDocument, baseUrl: string): void {
  const base = new URL(baseUrl);

  // Resolve image sources — including the lazy-load attributes preserved by
  // cleanAttributes. If we miss these, lazy images stay as relative refs
  // that can't be fetched downstream.
  const imageUrlAttrs = ["src", "data-src", "data-original", "data-lazy-src"];
  for (const element of document.querySelectorAll("img")) {
    for (const attr of imageUrlAttrs) {
      const value = element.getAttribute(attr);
      if (value && !value.startsWith("http") && !value.startsWith("data:")) {
        try {
          element.setAttribute(attr, new URL(value, base).href);
        } catch {
          // Ignore invalid URLs
        }
      }
    }
  }

  // Resolve link hrefs
  for (const element of document.querySelectorAll("a")) {
    const href = element.getAttribute("href");
    if (
      href &&
      !href.startsWith("http") &&
      !href.startsWith("#") &&
      !href.startsWith("mailto:")
    ) {
      try {
        element.setAttribute("href", new URL(href, base).href);
      } catch {
        // Ignore invalid URLs
      }
    }
  }
}
