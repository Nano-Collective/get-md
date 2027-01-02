// src/converters/docx-converter.ts

import { convertToMarkdown } from "../index.js";
import type { MarkdownOptions, MarkdownResult } from "../types.js";
import {
  childElements,
  getAttributeValue,
  parseXml,
  selectXml,
  textContent,
  type XmlElement,
} from "../utils/xml-dom.js";

// ============================================================================
// OOXML Constants
// ============================================================================

/** Word heading style name → heading level.
 * Covers both the space-separated ("Heading 1") and compact ("Heading1")
 * naming conventions used by different Word versions and templates. */
const BUILTIN_HEADING_STYLES: Record<string, number> = {
  // Space-separated (most common)
  "Heading 1": 1,
  "Heading 2": 2,
  "Heading 3": 3,
  "Heading 4": 4,
  "Heading 5": 5,
  "Heading 6": 6,
  // Compact (used by some templates, non-English versions)
  Heading1: 1,
  Heading2: 2,
  Heading3: 3,
  Heading4: 4,
  Heading5: 5,
  Heading6: 6,
  // Title / Subtitle
  Title: 1,
  Subtitle: 2,
};

// ============================================================================
// Public API
// ============================================================================

/**
 * Convert a DOCX file to Markdown using get-md's full pipeline.
 *
 * Extracts `word/document.xml` from the .docx ZIP, parses the OOXML
 * structure into semantic HTML, then feeds through the existing
 * Turndown-based pipeline for high-quality Markdown output.
 *
 * @param docxBuffer - The .docx file as a Buffer
 * @param options   - Standard get-md MarkdownOptions
 * @returns MarkdownResult with markdown, metadata, and stats
 */
export async function convertDocxToMarkdown(
  docxBuffer: Buffer,
  options?: MarkdownOptions,
): Promise<MarkdownResult> {
  const html = await convertDocxToHtml(docxBuffer);
  // Feed through get-md's existing HTML → Markdown pipeline.
  // Disable Readability — the docx converter already gives clean, structured HTML.
  return convertToMarkdown(html, {
    ...options,
    extractContent: false,
  });
}

/**
 * Convert a DOCX file (as Buffer) to HTML by parsing the OOXML structure.
 *
 * Supported:
 * - Headings (via paragraph style names: "Heading 1", "Heading 2", etc.)
 * - Bold, italic, underline, strikethrough runs
 * - Ordered and unordered lists (via numbering properties)
 * - Tables
 * - Basic text content
 */
export async function convertDocxToHtml(docxBuffer: Buffer): Promise<string> {
  const { documentXml, numberingXml } = await extractDocxParts(docxBuffer);
  const numbering = numberingXml ? parseNumbering(numberingXml) : new Map();
  return parseDocumentXml(documentXml, numbering);
}

// ============================================================================
// ZIP extraction
// ============================================================================

/**
 * Guard against decompression bombs: refuse to inflate a single OOXML part
 * larger than this. Real Word documents keep document.xml well under this.
 */
const MAX_ENTRY_BYTES = 100 * 1024 * 1024; // 100 MB

interface DocxParts {
  documentXml: string;
  /** word/numbering.xml, when present (absent for documents with no lists). */
  numberingXml: string | null;
}

/**
 * Extract the OOXML parts we care about (document.xml, numbering.xml) from a
 * .docx ZIP archive. Uses node-stream-zip (lightweight, zero-dep ZIP reader).
 */
async function extractDocxParts(docxBuffer: Buffer): Promise<DocxParts> {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");

  // node-stream-zip requires a file path, not a buffer. Use a private temp
  // directory (mkdtemp) instead of a predictable name in the shared tmpdir.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "get-md-docx-"));
  const tmpFile = path.join(tmpDir, "input.docx");
  fs.writeFileSync(tmpFile, docxBuffer);

  try {
    const { default: StreamZip } = await import("node-stream-zip");
    const zip = new StreamZip.async({ file: tmpFile });
    try {
      const entries = await zip.entries();

      const documentEntry = entries["word/document.xml"];
      if (!documentEntry) {
        throw new Error(
          "Invalid DOCX: word/document.xml not found (is this a valid, unencrypted .docx?)",
        );
      }
      if (documentEntry.size > MAX_ENTRY_BYTES) {
        throw new Error(
          `Refusing to extract oversized DOCX part (${documentEntry.size} bytes > ${MAX_ENTRY_BYTES} limit)`,
        );
      }

      const documentXml = (await zip.entryData("word/document.xml")).toString(
        "utf-8",
      );

      let numberingXml: string | null = null;
      const numberingEntry = entries["word/numbering.xml"];
      if (numberingEntry && numberingEntry.size <= MAX_ENTRY_BYTES) {
        numberingXml = (await zip.entryData("word/numbering.xml")).toString(
          "utf-8",
        );
      }

      return { documentXml, numberingXml };
    } finally {
      await zip.close();
    }
  } catch (error) {
    // Wrap low-level zip errors ("Bad archive", "Entry not found", etc.) in a
    // clear message so callers know the input isn't a usable .docx.
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("Invalid DOCX") || message.startsWith("Refusing")) {
      throw error;
    }
    throw new Error(`Failed to read DOCX archive: ${message}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// Numbering (word/numbering.xml) → list type resolution
// ============================================================================

/**
 * Map of `numId` → (`ilvl` → "ul" | "ol"), resolved from numbering.xml.
 * A `numId` references a `w:num`, which references an `abstractNumId`, whose
 * per-level `w:numFmt` tells us bullet (ul) vs. numbered (ol).
 */
type NumberingMap = Map<string, Map<number, "ul" | "ol">>;

function parseNumbering(numberingXml: string): NumberingMap {
  const document = parseXml(numberingXml);

  // abstractNumId → (ilvl → type)
  const abstractLevels = new Map<string, Map<number, "ul" | "ol">>();
  for (const element of selectXml("w\\:abstractNum", document)) {
    const abstractId = getAttributeValue(element, "w:abstractNumId");
    if (!abstractId) continue;
    const levels = new Map<number, "ul" | "ol">();
    for (const lvlEl of selectXml("w\\:lvl", element)) {
      const ilvl = Number.parseInt(
        getAttributeValue(lvlEl, "w:ilvl") ?? "0",
        10,
      );
      const fmtEl = selectXml("w\\:numFmt", lvlEl)[0];
      const fmt = fmtEl ? (getAttributeValue(fmtEl, "w:val") ?? "") : "";
      levels.set(Number.isNaN(ilvl) ? 0 : ilvl, fmt === "bullet" ? "ul" : "ol");
    }
    abstractLevels.set(abstractId, levels);
  }

  // numId → abstractNumId
  const numbering: NumberingMap = new Map();
  for (const element of selectXml("w\\:num", document)) {
    const numId = getAttributeValue(element, "w:numId");
    const abstractEl = selectXml("w\\:abstractNumId", element)[0];
    const abstractId = abstractEl
      ? getAttributeValue(abstractEl, "w:val")
      : undefined;
    if (!numId || abstractId === undefined) continue;
    const levels = abstractLevels.get(abstractId);
    if (levels) numbering.set(numId, levels);
  }

  return numbering;
}

/** Resolve a (numId, ilvl) to a list type, defaulting to bullet (ul). */
function resolveListType(
  numbering: NumberingMap,
  numId: string | undefined,
  ilvl: number,
): "ul" | "ol" {
  if (!numId) return "ul";
  return numbering.get(numId)?.get(ilvl) ?? "ul";
}

// ============================================================================
// OOXML → HTML
// ============================================================================

function parseDocumentXml(xml: string, numbering: NumberingMap): string {
  const document = parseXml(xml);

  const body = selectXml("w\\:body", document)[0];
  if (!body) return "";

  const htmlParts: string[] = [];
  let listState: { type: "ul" | "ol" } | null = null;

  for (const element of childElements(body)) {
    const tagName = element.name?.toLowerCase() ?? "";

    if (tagName === "w:p") {
      const result = processParagraph(element, numbering);

      if (result.isList) {
        const listType = result.listType ?? "ul";
        if (!listState || listState.type !== listType) {
          if (listState) htmlParts.push(`</${listState.type}>`);
          htmlParts.push(`<${listType}>`);
          listState = { type: listType };
        }
        htmlParts.push(`<li>${result.html}</li>`);
      } else {
        closeList(htmlParts, listState);
        listState = null;
        if (result.html) htmlParts.push(result.html);
      }
    } else if (tagName === "w:tbl") {
      closeList(htmlParts, listState);
      listState = null;
      const tableHtml = processTable(element);
      if (tableHtml) htmlParts.push(tableHtml);
    }
  }

  closeList(htmlParts, listState);

  return htmlParts.join("\n");
}

function closeList(
  htmlParts: string[],
  listState: { type: "ul" | "ol" } | null,
): void {
  if (listState) htmlParts.push(`</${listState.type}>`);
}

// ============================================================================
// Paragraph processing
// ============================================================================

interface ParagraphResult {
  html: string;
  isList: boolean;
  listType?: "ul" | "ol";
}

function processParagraph(
  paragraph: XmlElement,
  numbering: NumberingMap,
): ParagraphResult {
  // Check for numbering (list item)
  const numPr = selectXml("w\\:numPr", paragraph)[0];
  const isList = numPr !== undefined;
  let listType: "ul" | "ol" = "ul";

  if (isList && numPr) {
    // Resolve bullet-vs-numbered from numbering.xml (numId + indent level),
    // falling back to bullet when the mapping is unavailable.
    const numIdEl = selectXml("w\\:numId", numPr)[0];
    const numId = numIdEl ? getAttributeValue(numIdEl, "w:val") : undefined;
    const ilvlEl = selectXml("w\\:ilvl", numPr)[0];
    const ilvl = Number.parseInt(
      (ilvlEl ? getAttributeValue(ilvlEl, "w:val") : undefined) ?? "0",
      10,
    );
    listType = resolveListType(numbering, numId, Number.isNaN(ilvl) ? 0 : ilvl);
  }

  // Get paragraph style name
  const styleEl = selectXml("w\\:pStyle", paragraph)[0];
  const styleName = styleEl ? (getAttributeValue(styleEl, "w:val") ?? "") : "";

  // Collect formatted text from runs
  const textParts: string[] = [];
  for (const run of selectXml("w\\:r", paragraph)) {
    const text = processRun(run);
    if (text) textParts.push(text);
  }

  // processRun() already escapes HTML entities in raw text content,
  // so we join the run output directly without re-escaping.
  // Double-escaping would corrupt formatting tags (e.g. <strong> → &lt;strong&gt;).
  const textContent = textParts.join("");

  // Check if this is a heading
  const headingLevel =
    BUILTIN_HEADING_STYLES[styleName] ??
    BUILTIN_HEADING_STYLES[styleName.toLowerCase()];

  if (headingLevel) {
    return {
      html: `<h${headingLevel}>${textContent}</h${headingLevel}>`,
      isList: false,
    };
  }

  // Empty paragraph
  if (!textContent.trim()) {
    return { html: "<p></p>", isList: false };
  }

  return {
    html: `<p>${textContent}</p>`,
    isList,
    listType: isList ? listType : undefined,
  };
}

// ============================================================================
// Run processing (text + inline formatting)
// ============================================================================

function processRun(run: XmlElement): string {
  // Check for images
  if (selectXml("w\\:drawing", run).length > 0) {
    return processImage();
  }

  // Collect text from w:t elements
  const texts: string[] = [];
  for (const tEl of selectXml("w\\:t", run)) {
    texts.push(textContent(tEl));
  }

  let content = escapeHtml(texts.join(""));
  if (!content) return "";

  // Apply run formatting
  const rPr = selectXml("w\\:rPr", run)[0];
  if (rPr) {
    if (selectXml("w\\:b", rPr).length > 0)
      content = `<strong>${content}</strong>`;
    if (selectXml("w\\:i", rPr).length > 0) content = `<em>${content}</em>`;
    if (selectXml("w\\:u", rPr).length > 0) content = `<u>${content}</u>`;
    if (selectXml("w\\:strike", rPr).length > 0) content = `<s>${content}</s>`;
  }

  return content;
}

// ============================================================================
// Image processing
// ============================================================================

function processImage(): string {
  // Full implementation would extract image binary from the ZIP.
  // For now, emit a placeholder.
  return `<img src="" alt="Image" />`;
}

// ============================================================================
// Table processing
// ============================================================================

function processTable(tbl: XmlElement): string {
  const rows: string[][] = [];

  // Use direct children (not recursive .find) so a nested table's rows/cells
  // don't get pulled into the outer table.
  for (const tr of childElements(tbl)) {
    if (tr.name?.toLowerCase() !== "w:tr") continue;
    const cells: string[] = [];

    for (const tc of childElements(tr)) {
      if (tc.name?.toLowerCase() !== "w:tc") continue;
      const cellTexts: string[] = [];
      for (const p of childElements(tc)) {
        if (p.name?.toLowerCase() !== "w:p") continue;
        const runTexts: string[] = [];
        for (const r of selectXml("w\\:r", p)) {
          for (const t of selectXml("w\\:t", r)) {
            runTexts.push(textContent(t));
          }
        }
        cellTexts.push(runTexts.join(""));
      }
      cells.push(cellTexts.join(" ").trim());
    }

    if (cells.length > 0) rows.push(cells);
  }

  if (rows.length === 0) return "";

  const htmlRows: string[] = [];
  // First row as header
  htmlRows.push(
    `<tr>${rows[0].map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>`,
  );
  // Remaining rows as data
  for (let i = 1; i < rows.length; i++) {
    htmlRows.push(
      `<tr>${rows[i].map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`,
    );
  }

  return `<table>\n${htmlRows.join("\n")}\n</table>`;
}

// ============================================================================
// Utilities
// ============================================================================

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
