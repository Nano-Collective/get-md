// src/parsers/markdown-parser.ts

import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";
import { LLMConverter } from "../converters/llm-converter.js";
import { checkLLMModel } from "../converters/llm-manager.js";
import { RemoteLlmConverter } from "../converters/remote-llm-converter.js";
import { extractMetadata } from "../extractors/metadata-extractor.js";
import { cleanHTML } from "../optimizers/html-cleaner.js";
import { formatForLLM } from "../optimizers/llm-formatter.js";
import { recoverMermaid } from "../optimizers/mermaid-recovery.js";
import { enhanceStructure } from "../optimizers/structure-enhancer.js";
import type {
  ContentMetadata,
  ContentSource,
  LLMEventCallback,
  LlmConfig,
  LocalLlamaConfig,
  MarkdownOptions,
  MarkdownResult,
  TurndownNode,
  TurndownRule,
} from "../types.js";
import { parseHtml } from "../utils/html-dom.js";
import { estimateTokens } from "../utils/tokens.js";

// Known language identifiers for code block detection validation.
// This set covers common languages that appear in highlight.js / Prism /
// GitHub Linguist class names. It is intentionally conservative — when in
// doubt we omit the language tag rather than guess wrong.
const KNOWN_LANGUAGES = new Set([
  // Web
  "javascript",
  "js",
  "jsx",
  "typescript",
  "ts",
  "tsx",
  "html",
  "htm",
  "xhtml",
  "css",
  "scss",
  "sass",
  "less",
  "json",
  "json5",
  "jsonld",
  "xml",
  "svg",
  "yaml",
  "yml",
  "wasm",
  "webassembly",
  // Systems
  "c",
  "cpp",
  "c++",
  "cc",
  "cxx",
  "h",
  "hpp",
  "rust",
  "rs",
  "go",
  "golang",
  "swift",
  "kotlin",
  "kt",
  "scala",
  "java",
  "groovy",
  "clojure",
  "clj",
  "python",
  "py",
  "python3",
  "rb",
  "ruby",
  "php",
  "perl",
  "pl",
  "lua",
  "r",
  "matlab",
  "zig",
  "nim",
  "crystal",
  "dart",
  "elixir",
  "ex",
  "erlang",
  "erl",
  "haskell",
  "hs",
  "ocaml",
  "ml",
  "fsharp",
  "fs",
  "fortran",
  "f90",
  // Shell / ops
  "bash",
  "sh",
  "shell",
  "zsh",
  "fish",
  "powershell",
  "ps",
  "ps1",
  "batch",
  "cmd",
  "dockerfile",
  "docker",
  "makefile",
  "make",
  "nginx",
  "apache",
  "toml",
  "ini",
  "cfg",
  "vim",
  "viml",
  "emacs",
  "elisp",
  // Data / query
  "sql",
  "mysql",
  "postgresql",
  "postgres",
  "sqlite",
  "graphql",
  "gql",
  "regex",
  "csv",
  "tsv",
  "markdown",
  "md",
  // Diagrams
  "mermaid",
  "dot",
  "graphviz",
  "plantuml",
  // Other
  "diff",
  "patch",
  "http",
  "wasm",
  "assembly",
  "asm",
  "llvm",
  "solidity",
  "vyper",
  "julia",
  "jl",
  "octave",
  "lisp",
  "scheme",
  "racket",
  "prolog",
  "ada",
  "cobol",
  "pascal",
  "delphi",
  "d",
  "objc",
  "objective-c",
  "v",
  "verilog",
  "vhdl",
  "glsl",
  "hlsl",
  "wgsl",
  "cmake",
  "bazel",
  "ninja",
  "terraform",
  "hcl",
  "puppet",
  "ansible",
  "proto",
  "protobuf",
  "thrift",
  // Plain text fallbacks
  "text",
  "txt",
  "plain",
  "none",
  "no-highlight",
]);

// Generic CSS class names that are NOT language identifiers.
// These commonly appear on <code> elements for styling purposes.
const GENERIC_CLASSES = new Set([
  "active",
  "highlight",
  "selected",
  "current",
  "focus",
  "disabled",
  "enabled",
  "visible",
  "hidden",
  "collapsed",
  "expanded",
  "open",
  "closed",
  "first",
  "last",
  "odd",
  "even",
  "primary",
  "secondary",
  "tertiary",
  "default",
  "success",
  "error",
  "warning",
  "info",
  "small",
  "medium",
  "large",
  "xlarge",
  "tiny",
  "left",
  "right",
  "center",
  "top",
  "bottom",
  "inline",
  "block",
  "flex",
  "grid",
  "light",
  "dark",
  "auto",
  "true",
  "false",
  "null",
  "undefined",
  "top-level",
  "nested",
  "leaf",
  "root",
]);

// Keys that `normalizeOptions` always populates with a concrete default.
// Everything else stays optional — see NormalizedMarkdownOptions below.
type DefaultedOptionKeys =
  | "extractContent"
  | "includeMeta"
  | "customRules"
  | "preserveElements"
  | "maxLength"
  | "includeImages"
  | "includeLinks"
  | "includeTables"
  | "aggressiveCleanup"
  | "timeout"
  | "followRedirects"
  | "maxRedirects"
  | "useLLM"
  | "llmTemperature"
  | "llmMaxTokens"
  | "llmFallback"
  | "validateMermaid";

type NormalizedMarkdownOptions = Required<
  Pick<MarkdownOptions, DefaultedOptionKeys>
> &
  Omit<MarkdownOptions, DefaultedOptionKeys>;

/**
 * Pick the LLM backend to use for this conversion. Precedence:
 *
 * 1. `opts.llm` (the new pluggable config block) — used as-is.
 * 2. Legacy `llmModelPath` / `llmTemperature` / `llmMaxTokens` shorthand —
 *    folded into a `local-llama` config so the zero-API-key ReaderLM path
 *    keeps working unchanged for existing users.
 */
function resolveLlmConfig(opts: NormalizedMarkdownOptions): LlmConfig {
  if (opts.llm) return opts.llm;
  const fallback: LocalLlamaConfig = { sdkProvider: "local-llama" };
  if (opts.llmModelPath) fallback.modelPath = opts.llmModelPath;
  if (opts.llmTemperature !== undefined) {
    fallback.temperature = opts.llmTemperature;
  }
  if (opts.llmMaxTokens !== undefined) fallback.maxTokens = opts.llmMaxTokens;
  return fallback;
}

export class MarkdownParser {
  // Build a fresh Turndown instance per conversion. Turndown holds rule state
  // on the instance, so reusing a single instance across calls causes
  // user-supplied `customRules` to accumulate and leak between conversions.
  private createTurndown(): TurndownService {
    const turndown = new TurndownService({
      headingStyle: "atx", // Use # style headings
      hr: "---", // Horizontal rule style
      bulletListMarker: "-", // Use - for lists
      codeBlockStyle: "fenced", // Use ``` for code blocks
      fence: "```", // Fence marker
      emDelimiter: "*", // Emphasis delimiter
      strongDelimiter: "**", // Strong delimiter
      linkStyle: "inlined", // Inline links
      linkReferenceStyle: "full", // Full reference links
    });

    // Add GitHub Flavored Markdown support (tables, strikethrough, etc.)
    turndown.use(gfm);

    // Set up custom rules optimized for LLMs
    this.setupLLMRules(turndown);

    return turndown;
  }

  /**
   * Convert HTML to Markdown (async version with LLM support)
   *
   * When `useLLM` option is true, this method will use a local LLM model
   * for conversion, providing higher quality output for complex HTML.
   */
  async convertAsync(
    input: string | ContentSource,
    options: MarkdownOptions = {},
  ): Promise<MarkdownResult> {
    const startTime = Date.now();
    const opts = this.normalizeOptions(options);

    const source: ContentSource =
      typeof input === "string" ? { type: "html", content: input } : input;

    if (source.type !== "html") {
      throw new Error(
        `Format '${source.type}' is not yet supported. Currently only 'html' is supported.`,
      );
    }

    const html = source.content;
    const sourceMetadata = source.metadata || {};

    // Prepare preprocessed HTML and metadata
    const { contentHtml, metadata, readabilitySuccess } =
      await this.preprocessHtml(html, opts);

    const mergedMetadata = { ...sourceMetadata, ...metadata };

    // Create event emitter that unifies both callback styles
    const emitEvent = this.createEventEmitter(opts);

    let markdown: string;

    // Decision point: Use LLM or Turndown
    if (opts.useLLM) {
      try {
        markdown = await this.convertWithLLM(
          contentHtml,
          opts,
          emitEvent,
          source.images,
        );
      } catch (error) {
        // Handle fallback to Turndown
        if (opts.llmFallback !== false) {
          const reason =
            error instanceof Error ? error.message : "Unknown error";
          await emitEvent({ type: "fallback-start", reason });
          markdown = this.convertWithTurndown(contentHtml, opts);
        } else {
          throw error;
        }
      }
    } else {
      markdown = this.convertWithTurndown(contentHtml, opts);
    }

    // Post-process and finalize
    return this.finalizeConversion(
      html,
      contentHtml,
      markdown,
      mergedMetadata,
      opts,
      readabilitySuccess,
      startTime,
    );
  }

  /**
   * Convert HTML to Markdown (sync version, uses Turndown only)
   *
   * For LLM-based conversion, use `convertAsync()` instead.
   */
  convert(
    input: string | ContentSource,
    options: MarkdownOptions = {},
  ): MarkdownResult {
    const startTime = Date.now();
    const opts = this.normalizeOptions(options);

    const source: ContentSource =
      typeof input === "string" ? { type: "html", content: input } : input;

    if (source.type !== "html") {
      throw new Error(
        `Format '${source.type}' is not yet supported. Currently only 'html' is supported.`,
      );
    }

    const html = source.content;
    const sourceMetadata = source.metadata || {};

    // Warn if LLM options are passed to sync method
    if (opts.useLLM) {
      console.warn(
        "LLM conversion is not available in sync convert(). Use convertAsync() instead.",
      );
    }

    // Disable extractContent for sync version since it requires async
    if (opts.extractContent) {
      console.warn(
        "Content extraction (Readability) is not available in sync convert(). Use convertAsync() instead. Falling back to raw HTML.",
      );
      opts.extractContent = false;
    }

    // Prepare preprocessed HTML and metadata (sync version)
    const { contentHtml, metadata, readabilitySuccess } =
      this.preprocessHtmlSync(html, opts);

    const mergedMetadata = { ...sourceMetadata, ...metadata };

    // Convert with Turndown (sync path)
    const markdown = this.convertWithTurndown(contentHtml, opts);

    // Post-process and finalize
    return this.finalizeConversion(
      html,
      contentHtml,
      markdown,
      mergedMetadata,
      opts,
      readabilitySuccess,
      startTime,
    );
  }

  /**
   * Preprocess HTML: extract content, clean, enhance structure, filter
   */
  private async preprocessHtml(
    html: string,
    opts: NormalizedMarkdownOptions,
  ): Promise<{
    contentHtml: string;
    metadata: ContentMetadata;
    readabilitySuccess: boolean;
  }> {
    // Step 0: Recover mermaid diagrams before they get stripped
    let contentHtml = recoverMermaid(html);
    let metadata: ContentMetadata = {};
    let readabilitySuccess = false;

    if (opts.extractContent) {
      try {
        const extracted = await this.extractMainContent(
          contentHtml,
          opts.baseUrl,
        );
        if (extracted) {
          contentHtml = extracted.content;
          metadata = extracted.metadata;
          readabilitySuccess = true;
        }
      } catch (error) {
        // Fallback to raw HTML if Readability fails or is unavailable (React Native)
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        console.warn(
          `Readability extraction failed: ${errorMessage}. Using raw HTML.`,
        );
      }
    }

    // Step 2: Additional metadata extraction
    const additionalMeta = extractMetadata(contentHtml, opts.baseUrl);
    metadata = { ...additionalMeta, ...metadata };

    // Step 3: Clean HTML (remove scripts, styles, ads, etc.)
    contentHtml = cleanHTML(contentHtml, {
      aggressive: opts.aggressiveCleanup,
      baseUrl: opts.baseUrl,
    });

    // Step 4: Enhance structure (improve heading hierarchy, etc.)
    contentHtml = enhanceStructure(contentHtml);

    // Step 4.5: Normalize code blocks (GitHub, etc.)
    contentHtml = this.normalizeCodeBlocks(contentHtml);

    // Step 5: Filter content based on options
    contentHtml = this.filterContent(contentHtml, opts);

    return { contentHtml, metadata, readabilitySuccess };
  }

  /**
   * Preprocess HTML: clean, enhance structure, filter (sync version - no content extraction)
   */
  private preprocessHtmlSync(
    html: string,
    opts: NormalizedMarkdownOptions,
  ): {
    contentHtml: string;
    metadata: ContentMetadata;
    readabilitySuccess: boolean;
  } {
    // Step 0: Recover mermaid diagrams before they get stripped
    let contentHtml = recoverMermaid(html);

    // Skip content extraction in sync version (requires async)
    let metadata: ContentMetadata = {};
    const readabilitySuccess = false;

    // Step 2: Additional metadata extraction
    const additionalMeta = extractMetadata(contentHtml, opts.baseUrl);
    metadata = { ...additionalMeta, ...metadata };

    // Step 3: Clean HTML (remove scripts, styles, ads, etc.)
    contentHtml = cleanHTML(contentHtml, {
      aggressive: opts.aggressiveCleanup,
      baseUrl: opts.baseUrl,
    });

    // Step 4: Enhance structure (improve heading hierarchy, etc.)
    contentHtml = enhanceStructure(contentHtml);

    // Step 4.5: Normalize code blocks (GitHub, etc.)
    contentHtml = this.normalizeCodeBlocks(contentHtml);

    // Step 5: Filter content based on options
    contentHtml = this.filterContent(contentHtml, opts);

    return { contentHtml, metadata, readabilitySuccess };
  }

  /**
   * Convert preprocessed HTML to Markdown using Turndown
   */
  private convertWithTurndown(
    contentHtml: string,
    opts: NormalizedMarkdownOptions,
  ): string {
    // Fresh Turndown per call so user-supplied custom rules don't accumulate
    // across successive convert()/convertAsync() invocations on the same parser.
    const turndown = this.createTurndown();

    if (opts.customRules && opts.customRules.length > 0) {
      this.applyCustomRules(turndown, opts.customRules);
    }

    // Convert to markdown
    let markdown = turndown.turndown(contentHtml);

    // Apply LLM-specific formatting
    markdown = formatForLLM(markdown);

    return markdown;
  }

  /**
   * Convert preprocessed HTML to Markdown using whichever LLM backend the
   * resolved config points at — local llama.cpp (the default) or any remote
   * AI SDK provider.
   */
  private async convertWithLLM(
    contentHtml: string,
    opts: NormalizedMarkdownOptions,
    emitEvent: LLMEventCallback,
    images?: Buffer[],
  ): Promise<string> {
    const resolved = resolveLlmConfig(opts);

    if (resolved.sdkProvider === "local-llama") {
      return this.convertWithLocalLlama(contentHtml, resolved, emitEvent);
    }
    return this.convertWithRemoteLlm(contentHtml, resolved, emitEvent, images);
  }

  /** Run the local ReaderLM-v2 path via node-llama-cpp */
  private async convertWithLocalLlama(
    contentHtml: string,
    config: LocalLlamaConfig,
    emitEvent: LLMEventCallback,
  ): Promise<string> {
    await emitEvent({ type: "model-check", status: "checking" });

    const modelStatus = await checkLLMModel({
      modelPath: config.modelPath,
    });

    if (!modelStatus.available) {
      await emitEvent({ type: "model-check", status: "not-found" });
      throw new Error(
        "LLM model not found. Download it first using downloadLLMModel() or the CLI command: getmd --download-model",
      );
    }

    await emitEvent({
      type: "model-check",
      status: "found",
      path: modelStatus.path,
    });

    const converter = new LLMConverter({
      modelPath: modelStatus.path || "",
      onEvent: emitEvent,
      temperature: config.temperature,
      maxTokens: config.maxTokens,
    });

    try {
      await converter.loadModel();
      return await converter.convert(contentHtml);
    } finally {
      await converter.unload();
    }
  }

  /** Run a remote (openai-compatible / anthropic / google) provider */
  private async convertWithRemoteLlm(
    contentHtml: string,
    config: Exclude<LlmConfig, LocalLlamaConfig>,
    emitEvent: LLMEventCallback,
    images?: Buffer[],
  ): Promise<string> {
    const converter = new RemoteLlmConverter({
      config,
      onEvent: emitEvent,
    });
    return converter.convert(contentHtml, images);
  }

  /**
   * Create a unified event emitter from options
   */
  private createEventEmitter(
    opts: NormalizedMarkdownOptions,
  ): LLMEventCallback {
    return async (event) => {
      // Call unified callback if provided
      if (opts.onLLMEvent) {
        await opts.onLLMEvent(event);
      }

      // Call simplified callbacks based on event type
      if (opts.onDownloadProgress && event.type === "download-progress") {
        opts.onDownloadProgress(
          event.downloaded,
          event.total,
          event.percentage,
        );
      }

      if (opts.onModelStatus) {
        if (event.type === "model-check") {
          if (event.status === "not-found") {
            opts.onModelStatus("not-found");
          }
        } else if (event.type === "model-loading") {
          opts.onModelStatus("loading");
        } else if (event.type === "model-loaded") {
          opts.onModelStatus("loaded");
        }
      }

      if (opts.onConversionProgress) {
        if (event.type === "conversion-start") {
          opts.onConversionProgress({ stage: "starting" });
        } else if (event.type === "conversion-progress") {
          opts.onConversionProgress({
            stage: "converting",
            percentage: event.tokensProcessed
              ? Math.min(100, event.tokensProcessed / 100)
              : undefined,
          });
        } else if (event.type === "conversion-complete") {
          opts.onConversionProgress({ stage: "complete", percentage: 100 });
        }
      }
    };
  }

  /**
   * Lightweight post-processing for markdown input. Unlike postProcess() which
   * normalizes HTML→Markdown Turndown output (heading spacing, list spacing,
   * etc.), this only applies safe normalizations to already-valid markdown:
   * collapse 3+ blank lines to 2, strip trailing whitespace.
   */
  public postProcessMarkdownInput(markdown: string): string {
    let result = markdown;
    // Collapse 3+ consecutive blank lines to 2
    result = result.replace(/\n{3,}/g, "\n\n");
    // Strip trailing whitespace from lines
    result = result.replace(/[^\S\n]+$/gm, "");
    return `${result.trim()}\n`;
  }

  /**
   * Post-process already-converted markdown: normalize spacing, headings,
   * lists, and code blocks. Public so the markdown-input path can reuse it.
   */
  public postProcessMarkdown(markdown: string): string {
    return this.postProcess(markdown);
  }

  /**
   * Wrap markdown content in YAML frontmatter from a metadata object.
   * Public so the markdown-input path can reuse it.
   */
  public addMarkdownFrontmatter(
    markdown: string,
    metadata: ContentMetadata,
  ): string {
    return this.addFrontmatter(markdown, metadata);
  }

  /**
   * Finalize conversion: add metadata, frontmatter, and calculate stats
   */
  private finalizeConversion(
    originalHtml: string,
    contentHtml: string,
    markdown: string,
    metadata: ContentMetadata,
    opts: NormalizedMarkdownOptions,
    readabilitySuccess: boolean,
    startTime: number,
  ): MarkdownResult {
    // Calculate word count and reading time from markdown
    const { wordCount, readingTime } = this.calculateMarkdownStats(markdown);
    metadata.wordCount = wordCount;
    metadata.readingTime = readingTime;

    // Add frontmatter if requested
    if (opts.includeMeta && Object.keys(metadata).length > 0) {
      markdown = this.addFrontmatter(markdown, metadata);
    }

    // Final cleanup
    markdown = this.postProcess(markdown);

    // Validate length
    if (opts.maxLength && markdown.length > opts.maxLength) {
      markdown = `${markdown.substring(0, opts.maxLength)}\n\n[Content truncated]`;
    }

    const processingTime = Date.now() - startTime;

    // Calculate statistics
    const { document } = parseHtml(contentHtml);
    const imageCount = opts.includeImages
      ? document.querySelectorAll("img").length
      : 0;
    const linkCount = opts.includeLinks
      ? document.querySelectorAll("a").length
      : 0;

    return {
      markdown,
      metadata,
      stats: {
        inputLength: originalHtml.length,
        outputLength: markdown.length,
        processingTime,
        readabilitySuccess,
        imageCount,
        linkCount,
        estimatedTokens: estimateTokens(markdown),
      },
    };
  }

  private async extractMainContent(
    html: string,
    baseUrl?: string,
  ): Promise<{ content: string; metadata: ContentMetadata } | null> {
    try {
      // Use happy-dom-without-node for DOM implementation
      // Works in Node.js, React Native, and browser environments
      const { Window } = await import("happy-dom-without-node");
      const { Readability } = await import("@mozilla/readability");

      // Save original process (happy-dom overrides it)
      const originalProcess =
        typeof globalThis !== "undefined"
          ? (globalThis as typeof globalThis & { process?: typeof process })
              .process
          : undefined;

      const window = new Window({
        url: baseUrl || "https://example.com",
      });
      const document = window.document;
      // This is safe - we're parsing user-provided HTML in an isolated happy-dom environment,
      // not in a browser context. The HTML is then processed by Readability for extraction.
      document.body.innerHTML = html; // nosemgrep: javascript.browser.security.insecure-document-method.insecure-document-method

      // Restore original process
      if (originalProcess && typeof globalThis !== "undefined") {
        (
          globalThis as typeof globalThis & { process?: typeof process }
        ).process = originalProcess;
      }

      // Cast to bypass TypeScript type checking
      // happy-dom-without-node implements enough of the DOM API for Readability
      const reader = new Readability(document as unknown as Document, {
        charThreshold: 500,
        keepClasses: true,
      });

      const article = reader.parse();

      if (!article) {
        return null;
      }

      return {
        content: article.content || "",
        metadata: {
          title: article.title || undefined,
          author: article.byline || undefined,
          excerpt: article.excerpt || undefined,
          siteName: article.siteName || undefined,
        },
      };
    } catch {
      // Content extraction not available
      throw new Error(
        "Content extraction failed. Set extractContent: false to skip content extraction.",
      );
    }
  }

  private normalizeCodeBlocks(html: string): string {
    const { document, serialize } = parseHtml(html);

    // Step 1: Handle sites that store clean code in data attributes
    // (e.g., GitHub, GitLab, and other code hosting platforms)
    // Check common data attribute names used by various platforms
    const codeDataAttributes = [
      "data-snippet-clipboard-copy-content", // GitHub
      "data-code-content", // Some documentation sites
      "data-clipboard-text", // Generic clipboard libraries
      "data-source", // Some CMS platforms
    ];

    codeDataAttributes.forEach((attrName) => {
      for (const container of document.querySelectorAll(
        `div[${attrName}], figure[${attrName}]`,
      )) {
        const pre = container.querySelector("pre");
        if (!pre) continue;

        // Get the clean code content from the data attribute
        const cleanCode = container.getAttribute(attrName);

        if (cleanCode) {
          // Create a code element and set its text content (this will auto-escape)
          const code = document.createElement("code");
          code.textContent = cleanCode;

          // Replace the pre content with standard <pre><code> structure
          pre.innerHTML = "";
          pre.appendChild(code);
        }
      }
    });

    // Step 2: Handle bare <pre> tags without <code> children
    // This catches code blocks from sites that don't use the <pre><code> pattern
    for (const pre of document.querySelectorAll("pre")) {
      // Skip if it already has a code child (already in correct format)
      if (pre.querySelector("code") !== null) {
        continue;
      }

      // Get the text content
      const codeContent = pre.textContent ?? "";

      // Skip if empty
      if (!codeContent.trim()) {
        continue;
      }

      // Wrap content in a code element
      const code = document.createElement("code");
      code.textContent = codeContent;

      // Replace the pre content with the code element
      pre.innerHTML = "";
      pre.appendChild(code);
    }

    return serialize();
  }

  private filterContent(
    html: string,
    options: NormalizedMarkdownOptions,
  ): string {
    const { document, serialize } = parseHtml(html);

    // Remove images if disabled
    if (!options.includeImages) {
      for (const element of document.querySelectorAll("img, picture, figure")) {
        element.remove();
      }
    }

    // Remove links if disabled (keep text content)
    if (!options.includeLinks) {
      for (const element of document.querySelectorAll("a")) {
        element.replaceWith(element.textContent ?? "");
      }
    }

    // Remove tables if disabled
    if (!options.includeTables) {
      for (const element of document.querySelectorAll("table")) {
        element.remove();
      }
    }

    return serialize();
  }

  private setupLLMRules(turndown: TurndownService): void {
    // Custom rule for better table formatting
    turndown.addRule("tables", {
      filter: "table",
      replacement: (_content, node) => {
        return this.convertTableToMarkdown(node as TurndownNode);
      },
    });

    // Custom rule for code blocks with language detection
    turndown.addRule("codeBlocks", {
      filter: "pre",
      replacement: (_content, node: TurndownNode) => {
        const code = node.querySelector?.("code");
        if (!code) {
          const content = node.textContent || "";
          return `\n\`\`\`\n${content}\n\`\`\`\n`;
        }

        // Detect language from class name — try multiple common patterns:
        //   language-js, lang-js, hljs-js, brush: js, data-language="js"
        const className = code.getAttribute?.("class") || code.className || "";
        const langMatch =
          className.match(/language-(\w+)/) ||
          className.match(/lang-(\w+)/) ||
          className.match(/hljs-(\w+)/) ||
          className.match(/brush:\s*(\w+)/) ||
          className.match(/^(\w+)$/); // single-word class like "js"

        let language = langMatch?.[1] || "";

        // Validate against known language identifiers to avoid false positives
        // from generic CSS classes like "active", "highlight", "selected"
        if (language && !KNOWN_LANGUAGES.has(language.toLowerCase())) {
          // Check if it looks like a language (short, alphabetic, common pattern)
          if (
            !/^[a-z]{1,10}$/i.test(language) ||
            GENERIC_CLASSES.has(language.toLowerCase())
          ) {
            language = "";
          }
        }

        const codeContent = code.textContent || "";
        return `\n\`\`\`${language}\n${codeContent}\n\`\`\`\n`;
      },
    });

    // Custom rule for better image handling with alt text
    turndown.addRule("images", {
      filter: "img",
      replacement: (_content, node: TurndownNode) => {
        const alt = node.alt || "Image";
        const src = node.src || node.getAttribute?.("data-src") || "";
        const title = node.title || "";

        if (!src) return "";

        if (title) {
          return `![${alt}](${src} "${title}")`;
        }
        return `![${alt}](${src})`;
      },
    });

    // Custom rule for blockquotes with better formatting
    turndown.addRule("blockquotes", {
      filter: "blockquote",
      replacement: (_content, node: TurndownNode) => {
        const text = node.textContent || "";
        const lines = text.trim().split("\n");
        return `\n${lines.map((line: string) => `> ${line}`).join("\n")}\n`;
      },
    });

    // Remove empty paragraphs and whitespace-only elements
    turndown.addRule("removeEmpty", {
      filter: (node: TurndownNode) => {
        return (
          ["P", "DIV", "SPAN"].includes(node.nodeName.toUpperCase()) &&
          (!node.textContent || node.textContent.trim() === "")
        );
      },
      replacement: () => "",
    });
  }

  private convertTableToMarkdown(table: TurndownNode): string {
    const { document } = parseHtml(table.outerHTML || "");
    const headers: string[] = [];
    const rows: string[][] = [];
    const alignments: string[] = [];

    // Extract headers and alignments
    const firstRow =
      document.querySelector("thead tr") ?? document.querySelector("tr");
    if (!firstRow) return "";

    for (const cell of firstRow.querySelectorAll("th, td")) {
      headers.push((cell.textContent ?? "").trim().replace(/\n/g, " "));

      // Detect alignment from style or align attribute
      const styleAlign = (cell as unknown as { style?: { textAlign?: string } })
        .style?.textAlign;
      const align =
        cell.getAttribute("align") ||
        (styleAlign === "center"
          ? "center"
          : styleAlign === "right"
            ? "right"
            : "left");
      alignments.push(align);
    }

    if (headers.length === 0) return "";

    // Extract rows
    const rowElements =
      document.querySelectorAll("thead").length > 0
        ? Array.from(document.querySelectorAll("tbody tr"))
        : Array.from(document.querySelectorAll("tr")).slice(1);
    for (const tr of rowElements) {
      const row: string[] = [];
      for (const td of tr.querySelectorAll("td")) {
        row.push((td.textContent ?? "").trim().replace(/\n/g, " "));
      }
      if (row.length > 0) {
        // Ensure row has same number of columns as headers
        while (row.length < headers.length) {
          row.push("");
        }
        rows.push(row.slice(0, headers.length));
      }
    }

    // Build markdown table
    let markdown = `\n| ${headers.join(" | ")} |\n`;

    // Add alignment row
    const alignRow = alignments.map((align) => {
      if (align === "center") return ":---:";
      if (align === "right") return "---:";
      return "---";
    });
    markdown += `| ${alignRow.join(" | ")} |\n`;

    // Add data rows
    rows.forEach((row) => {
      markdown += `| ${row.join(" | ")} |\n`;
    });

    return `${markdown}\n`;
  }

  private applyCustomRules(
    turndown: TurndownService,
    rules: TurndownRule[],
  ): void {
    rules.forEach((rule) => {
      turndown.addRule(rule.name, {
        filter: rule.filter as unknown as TurndownService.Filter,
        replacement: rule.replacement as TurndownService.ReplacementFunction,
      });
    });
  }

  private addFrontmatter(markdown: string, metadata: ContentMetadata): string {
    // Build YAML frontmatter
    const yaml: string[] = ["---"];

    Object.entries(metadata).forEach(([key, value]: [string, unknown]) => {
      if (value !== undefined && value !== null) {
        // Escape string values with quotes if they contain special chars
        const yamlValue: string | number =
          typeof value === "string" && /[:\n\r]/.test(value)
            ? `"${value.replace(/"/g, '\\"')}"`
            : (value as string | number);
        yaml.push(`${key}: ${String(yamlValue)}`);
      }
    });

    yaml.push("---");

    return `${yaml.join("\n")}\n\n${markdown}`;
  }

  private calculateMarkdownStats(markdown: string): {
    wordCount: number;
    readingTime: number;
  } {
    // Remove frontmatter if present
    let contentOnly = markdown;
    if (markdown.startsWith("---")) {
      const frontmatterEnd = markdown.indexOf("---", 3);
      if (frontmatterEnd !== -1) {
        contentOnly = markdown.substring(frontmatterEnd + 3).trim();
      }
    }

    // Count words in the actual content (excluding code blocks and URLs)
    // Remove code blocks first
    contentOnly = contentOnly.replace(/```[\s\S]*?```/g, "");
    // Remove inline code
    contentOnly = contentOnly.replace(/`[^`]+`/g, "");
    // Remove URLs
    contentOnly = contentOnly.replace(/https?:\/\/[^\s)]+/g, "");
    // Remove markdown link syntax but keep the text
    contentOnly = contentOnly.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    // Remove image syntax
    contentOnly = contentOnly.replace(/!\[([^\]]*)\]\([^)]+\)/g, "");

    // Count words
    const words = contentOnly
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0);
    const wordCount = words.length;

    // Calculate reading time (250 words per minute is more realistic)
    const readingTime = Math.ceil(wordCount / 250);

    return { wordCount, readingTime };
  }

  private postProcess(markdown: string): string {
    // Remove excessive blank lines (more than 2 consecutive)
    markdown = markdown.replace(/\n{3,}/g, "\n\n");

    // Clean up list formatting (remove blank lines within lists)
    markdown = markdown.replace(
      /^(-|\d+\.)\s+(.+?)(\n\n)(-|\d+\.)/gm,
      "$1 $2\n$4",
    );

    // Ensure code blocks have spacing
    markdown = markdown.replace(/([^\n])\n```/g, "$1\n\n```");
    markdown = markdown.replace(/```\n([^`\n])/g, "```\n\n$1");

    // Fix heading spacing (ensure blank line before headings, but not right after frontmatter)
    markdown = markdown.replace(/([^\n-])\n(#{1,6}\s)/g, "$1\n\n$2");

    // Ensure consistent spacing around horizontal rules (but not frontmatter delimiters)
    // Only add spacing to --- that are not at the start and not part of frontmatter
    const lines = markdown.split("\n");
    let frontmatterCount = 0;

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() === "---") {
        frontmatterCount++;
        if (frontmatterCount <= 2) {
          continue;
        }
      }

      // After frontmatter is closed, add spacing around horizontal rules
      if (
        frontmatterCount >= 2 &&
        lines[i].trim() === "---" &&
        i > 0 &&
        i < lines.length - 1
      ) {
        if (lines[i - 1].trim() !== "" && !lines[i - 1].startsWith("#")) {
          lines.splice(i, 0, "");
          i++;
        }
        if (lines[i + 1].trim() !== "" && !lines[i + 1].startsWith("#")) {
          lines.splice(i + 1, 0, "");
          i++;
        }
      }
    }

    markdown = lines.join("\n");

    // Remove trailing whitespace from lines
    markdown = markdown.replace(/[^\S\n]+$/gm, "");

    return `${markdown.trim()}\n`;
  }

  private normalizeOptions(
    options: MarkdownOptions,
  ): NormalizedMarkdownOptions {
    return {
      // Core options
      extractContent: options.extractContent ?? true,
      includeMeta: options.includeMeta ?? true,
      customRules: options.customRules ?? [],
      preserveElements: options.preserveElements ?? [],
      maxLength: options.maxLength ?? 1000000,
      baseUrl: options.baseUrl,
      includeImages: options.includeImages ?? true,
      includeLinks: options.includeLinks ?? true,
      includeTables: options.includeTables ?? true,
      aggressiveCleanup: options.aggressiveCleanup ?? true,
      validateMermaid: options.validateMermaid ?? false,

      // URL fetching options
      isUrl: options.isUrl,
      timeout: options.timeout ?? 15000,
      followRedirects: options.followRedirects ?? true,
      maxRedirects: options.maxRedirects ?? 5,
      headers: options.headers,
      userAgent: options.userAgent,
      maxBytes: options.maxBytes,
      retries: options.retries,
      retryDelay: options.retryDelay,
      cache: options.cache,
      cacheMaxAge: options.cacheMaxAge,

      // LLM options
      useLLM: options.useLLM ?? false,
      llm: options.llm,
      llmModelPath: options.llmModelPath,
      llmTemperature: options.llmTemperature ?? 0.1,
      llmMaxTokens: options.llmMaxTokens ?? 8192,
      llmFallback: options.llmFallback ?? true,
      onLLMEvent: options.onLLMEvent,
      onDownloadProgress: options.onDownloadProgress,
      onModelStatus: options.onModelStatus,
      onConversionProgress: options.onConversionProgress,
    };
  }
}
