export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInline(escapedLine: string): string {
  const inlineCodes: string[] = [];
  let text = escapedLine.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${code}</code>`);
    return `@@IC_${idx}@@`;
  });

  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  return text.replace(/@@IC_(\d+)@@/g, (_m, idx: string) => inlineCodes[Number(idx)] ?? "");
}

function renderTextSegment(escapedSegment: string): string {
  const lines = escapedSegment.split("\n");
  const out: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let quoteLines: string[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) return;
    out.push(`<p>${paragraphLines.map(formatInline).join("<br/>")}</p>`);
    paragraphLines = [];
  };

  const flushList = (): void => {
    if (!listType) return;
    out.push(`</${listType}>`);
    listType = null;
  };

  const flushQuote = (): void => {
    if (quoteLines.length === 0) return;
    out.push(`<blockquote>${quoteLines.map(formatInline).join("<br/>")}</blockquote>`);
    quoteLines = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed === "") {
      flushParagraph();
      flushList();
      flushQuote();
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      flushParagraph();
      flushList();
      flushQuote();
      out.push("<hr/>");
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      flushList();
      flushQuote();
      const level = headingMatch[1].length;
      out.push(`<h${level}>${formatInline(headingMatch[2])}</h${level}>`);
      continue;
    }

    const quoteMatch = /^&gt;\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      quoteLines.push(quoteMatch[1]);
      continue;
    }
    flushQuote();

    const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      if (listType !== "ul") {
        flushList();
        listType = "ul";
        out.push("<ul>");
      }
      out.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      if (listType !== "ol") {
        flushList();
        listType = "ol";
        out.push("<ol>");
      }
      out.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushList();
  flushQuote();
  return out.join("");
}

/**
 * Lightweight, XSS-safe markdown renderer with fenced code block headers,
 * headings, lists, blockquotes, horizontal rules, and inline formatting.
 */
export function renderMarkdownSafe(text: string): string {
  const escaped = escapeHtml(text);
  const blocks: string[] = [];

  const withPlaceholders = escaped.replace(
    /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g,
    (_m, lang: string, code: string) => {
      const idx = blocks.length;
      const langLabel = lang ? lang : "code";
      const trimmedCode = code.replace(/\n$/, "");
      blocks.push(
        `<div class="code-block">` +
          `<div class="code-block-header">` +
          `<span class="code-lang">${langLabel}</span>` +
          `<button type="button" class="code-copy-btn" title="Copy code">Copy</button>` +
          `</div>` +
          `<pre><code>${trimmedCode}</code></pre>` +
          `</div>`,
      );
      return `\n@@CODEBLOCK_${idx}@@\n`;
    },
  );

  const segments = withPlaceholders.split(/@@CODEBLOCK_(\d+)@@/);
  const parts: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (i % 2 === 0) {
      if (segments[i]) {
        parts.push(renderTextSegment(segments[i]));
      }
    } else {
      const idx = Number(segments[i]);
      if (blocks[idx]) {
        parts.push(blocks[idx]);
      }
    }
  }

  return parts.join("");
}
