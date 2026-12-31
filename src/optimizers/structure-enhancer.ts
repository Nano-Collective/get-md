// src/optimizers/structure-enhancer.ts

import { parseHtml } from "../utils/html-dom.js";

/**
 * Enhance HTML structure for better markdown conversion
 * - Improve heading hierarchy
 * - Clean up nested elements
 * - Normalize structure
 */
export function enhanceStructure(html: string): string {
  const { document, serialize } = parseHtml(html);

  // 1. Normalize heading hierarchy
  normalizeHeadings(document);

  // 2. Unwrap unnecessary nested elements
  unwrapRedundantElements(document);

  // 3. Convert divs with heading-like content to actual headings
  convertPseudoHeadings(document);

  return serialize();
}

type ParsedDocument = ReturnType<typeof parseHtml>["document"];

function normalizeHeadings(document: ParsedDocument): void {
  // Ensure headings have proper hierarchy
  const headings = Array.from(
    document.querySelectorAll("h1, h2, h3, h4, h5, h6"),
  );

  // Adjust heading levels if they skip
  let lastLevel = 0;
  for (const element of headings) {
    const level = Number.parseInt(element.tagName.substring(1), 10);
    if (level > lastLevel + 1) {
      const newLevel = lastLevel + 1;
      const newHeading = document.createElement(`h${newLevel}`);
      for (const child of Array.from(element.childNodes)) {
        newHeading.appendChild(child);
      }
      element.replaceWith(newHeading);
      lastLevel = newLevel;
    } else {
      lastLevel = level;
    }
  }
}

function unwrapRedundantElements(document: ParsedDocument): void {
  // Remove redundant nested divs and spans
  for (const element of document.querySelectorAll(
    "div > div:only-child, span > span:only-child",
  )) {
    if (element.childNodes.length > 0) {
      element.replaceWith(...Array.from(element.childNodes));
    }
  }

  // Unwrap paragraphs that only contain another block element
  for (const element of document.querySelectorAll("p")) {
    if (element.children.length !== 1) continue;

    const tagName = element.children[0]?.tagName?.toLowerCase();
    if (
      tagName &&
      ["div", "blockquote", "pre", "ul", "ol", "table"].includes(tagName)
    ) {
      if (element.childNodes.length > 0) {
        element.replaceWith(...Array.from(element.childNodes));
      }
    }
  }
}

function convertPseudoHeadings(document: ParsedDocument): void {
  // Convert divs/spans that look like headings into actual headings
  for (const element of document.querySelectorAll("div, span")) {
    const text = element.textContent?.trim() ?? "";

    // Skip if it has children that aren't just text
    if (element.children.length > 0) continue;

    // Check if it looks like a heading (short, possibly styled)
    const className = element.getAttribute("class") || "";
    const style = element.getAttribute("style") || "";

    if (
      text.length > 0 &&
      text.length < 100 &&
      (className.toLowerCase().includes("title") ||
        className.toLowerCase().includes("heading") ||
        style.includes("font-weight: bold") ||
        style.includes("font-weight:bold"))
    ) {
      // Convert to h3 by default
      const newHeading = document.createElement("h3");
      newHeading.textContent = text;
      element.replaceWith(newHeading);
    }
  }
}
