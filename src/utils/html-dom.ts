import { Window } from "happy-dom-without-node";

export interface ParsedHtml {
  window: Window;
  document: Window["document"];
  serialize: () => string;
}

/**
 * Parse a full HTML document, keeping the document-level `<html lang>` and
 * `<head>` metadata addressable through `document.documentElement`.
 */
export function parseDocumentHtml(
  html: string,
  url = "https://example.com",
): Window["document"] {
  const savedProcess = globalThis.process;
  const window = new Window({ url });
  window.document.write(html);
  if (savedProcess) {
    globalThis.process = savedProcess;
  }
  return window.document;
}

/**
 * Parse an HTML fragment into a DOM, mirroring `cheerio.load(html)`:
 * the input becomes the body content and `serialize()` returns it back
 * without an extra `<html>`/`<body>` wrapper.
 */
export function parseHtml(
  html: string,
  url = "https://example.com",
): ParsedHtml {
  const savedProcess = globalThis.process;
  const window = new Window({ url });
  const document = window.document;
  // This parses user-provided HTML in an isolated happy-dom window.
  // nosemgrep: javascript.browser.security.insecure-document-method.insecure-document-method
  document.body.innerHTML = html;
  if (savedProcess) {
    globalThis.process = savedProcess;
  }

  return {
    window,
    document,
    serialize: () => {
      // happy-dom's innerHTML serializer does not escape text content, which
      // would turn a literal `<` into markup downstream. XMLSerializer keeps
      // the text-safe escaping cheerio produced.
      const serializer = new window.XMLSerializer();
      return Array.from(document.body.childNodes)
        .map((node) => serializer.serializeToString(node))
        .join("");
    },
  };
}
