// src/utils/validators.ts

import { parseHtml } from "./html-dom.js";

/**
 * Validate if HTML contains extractable content
 */
export function hasContent(html: string): boolean {
  if (!html || typeof html !== "string") {
    return false;
  }

  try {
    const { document } = parseHtml(html);

    // Remove scripts, styles, and common noise
    for (const element of document.querySelectorAll(
      "script, style, nav, header, footer",
    )) {
      element.remove();
    }

    // Get text content
    const text = document.body.textContent?.trim() ?? "";

    // Consider it has content if there's at least 100 characters of text
    return text.length >= 100;
  } catch {
    return false;
  }
}
