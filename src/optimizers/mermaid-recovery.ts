import { parseHtml } from "../utils/html-dom.js";

/**
 * Recover the original Mermaid source text from HTML that contains rendered Mermaid diagrams.
 * This ensures that diagram content is not lost during HTML-to-Markdown conversion when
 * client-side scripts have already executed.
 */
export function recoverMermaid(html: string): string {
  const { document, serialize } = parseHtml(html);

  const selectors = [
    ".mermaid",
    "pre.mermaid",
    "[data-processed='true']",
    "svg[id^='mermaid-']",
    "svg.mermaid",
  ];

  const processedNodes = new Set<unknown>();

  for (const element of document.querySelectorAll(selectors.join(", "))) {
    let container = element;

    if (container.tagName?.toLowerCase() === "svg") {
      const parent = container.parentElement;
      if (
        parent &&
        ["div", "pre", "figure"].includes(parent.tagName?.toLowerCase() ?? "")
      ) {
        container = parent;
      }
    }

    if (processedNodes.has(container)) continue;
    processedNodes.add(container);

    const source = extractMermaidSource(container);

    if (source) {
      const code = document.createElement("code");
      code.setAttribute("class", "language-mermaid");
      code.textContent = source;
      const pre = document.createElement("pre");
      pre.appendChild(code);
      container.replaceWith(pre);
    }
  }

  return serialize();
}

type ParsedElement = NonNullable<
  ReturnType<ReturnType<typeof parseHtml>["document"]["querySelector"]>
>;

function siblingsOf(element: ParsedElement): ParsedElement[] {
  const parent = element.parentElement;
  if (!parent) return [];
  return Array.from(parent.children).filter(
    (child) => child !== element,
  ) as ParsedElement[];
}

function findByTagAndType(
  elements: ParsedElement[],
  tagName: string,
  type: string,
): ParsedElement | undefined {
  return elements.find(
    (element) =>
      element.tagName?.toLowerCase() === tagName &&
      element.getAttribute("type") === type,
  );
}

function extractMermaidSource(container: ParsedElement): string | null {
  const script = container.querySelector('script[type="text/mermaid"]');
  if (script) {
    const text = script.textContent?.trim();
    if (text) return text;
  }

  const siblingScript = findByTagAndType(
    siblingsOf(container),
    "script",
    "text/mermaid",
  );
  if (siblingScript) {
    const text = siblingScript.textContent?.trim();
    if (text) return text;
  }

  const dataAttrs = [
    "data-code",
    "data-mermaid",
    "data-src",
    "data-original",
    "data-source",
  ];
  for (const attr of dataAttrs) {
    const val = container.getAttribute(attr);
    if (val) return val.trim();
  }

  if (
    container.tagName?.toLowerCase() === "pre" &&
    container.querySelector("svg") === null
  ) {
    const text = container.textContent?.trim();
    if (text) return text;
  }

  const hidden =
    container.querySelector("pre[hidden], template, textarea[hidden]") ??
    findByHiddenSibling(siblingsOf(container));
  if (hidden) {
    const text =
      hidden.textContent?.trim() ||
      (hidden as unknown as { value?: string }).value?.trim();
    if (text) return text;
  }

  const svg =
    container.tagName?.toLowerCase() === "svg"
      ? container
      : container.querySelector("svg");
  if (svg) {
    const desc = svg.querySelector("desc")?.textContent?.trim();
    if (desc && isLikelyMermaidSource(desc)) {
      return desc;
    }
    const title = svg.querySelector("title")?.textContent?.trim();
    if (title && isLikelyMermaidSource(title)) {
      return title;
    }
    const ariaLabel = svg.getAttribute("aria-label")?.trim();
    if (ariaLabel && isLikelyMermaidSource(ariaLabel)) {
      return ariaLabel;
    }
  }

  return null;
}

function findByHiddenSibling(
  elements: ParsedElement[],
): ParsedElement | undefined {
  return elements.find((element) => {
    const tag = element.tagName?.toLowerCase();
    return (
      (tag === "pre" && element.hasAttribute("hidden")) ||
      tag === "template" ||
      (tag === "textarea" && element.hasAttribute("hidden"))
    );
  });
}

/**
 * Validates if the fallback text is actually a Mermaid source and not just
 * accessibility text like "Created with Mermaid" or "flowchart".
 */
function isLikelyMermaidSource(text: string): boolean {
  if (text.includes("\n") || text.includes(";")) {
    return true;
  }

  const t = text.trim();
  const keywords = [
    "graph ",
    "sequenceDiagram",
    "gantt",
    "classDiagram",
    "stateDiagram",
    "pie",
    "flowchart ",
    "erDiagram",
    "journey",
    "gitGraph",
    "mindmap",
    "timeline",
  ];

  const hasKeyword = keywords.some((k) => t.startsWith(k));

  if (
    hasKeyword &&
    (t.includes("-->") || t.includes("->") || t.includes(":") || t.length > 20)
  ) {
    return true;
  }

  return false;
}
