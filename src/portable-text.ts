// Page bodies as Portable Text, the rich-text format EmDash stores: an H2 per section, then the body's
// Markdown subset (paragraphs, line breaks, [links](url), **bold**, "- " / "1. " lists and tables). Plain text
// only: nothing here is HTML, so a page can't inject markup, and only http(s), relative and #anchor links are kept.
// Kept in step with LucideSEO's own EmDash publishing, so both paths produce the same blocks.

type MarkdownTable = { header: string[]; rows: string[][] };

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/** A block that is a table, or null. Rows are padded or cut to the header's width. */
function parseMarkdownTable(block: string): MarkdownTable | null {
  const lines = block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2 || !lines.every((line) => line.startsWith("|"))) return null;
  if (!/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(lines[1]!)) return null;
  const header = cells(lines[0]!);
  if (header.length < 2) return null;
  const rows = lines.slice(2).map((line) => {
    const row = cells(line).slice(0, header.length);
    while (row.length < header.length) row.push("");
    return row;
  });
  return { header, rows };
}

type Span = { _type: "span"; _key: string; text: string; marks: string[] };
type MarkDef = { _type: "link"; _key: string; href: string };
export type PortableTextTextBlock = {
  _type: "block";
  _key: string;
  style: "normal" | "h2";
  children: Span[];
  markDefs: MarkDef[];
  listItem?: "bullet" | "number";
  level?: number;
};
type TableCell = { _type: "tableCell"; _key: string; content: Span[]; markDefs: MarkDef[]; isHeader?: boolean };
export type PortableTextTableBlock = {
  _type: "table";
  _key: string;
  hasHeaderRow: boolean;
  rows: Array<{ _type: "tableRow"; _key: string; cells: TableCell[] }>;
};
export type PortableTextBlock = PortableTextTextBlock | PortableTextTableBlock;

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const INLINE = /\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)|\*\*([^*\n]{1,2000})\*\*/g;

function safeHref(raw: string) {
  const url = raw.trim();
  if (/^https?:\/\//i.test(url) || url.startsWith("/") || url.startsWith("#")) return url;
  return null;
}

/** Keys only need to be unique within the document; counting keeps them stable for the same draft. */
function keyMaker() {
  let next = 0;
  return () => `k${(next++).toString(36)}`;
}

/** Spans and link definitions for one line of inline Markdown (links and bold). */
function inlineSpans(text: string, key: () => string): { children: Span[]; markDefs: MarkDef[] } {
  const children: Span[] = [];
  const markDefs: MarkDef[] = [];
  const push = (value: string, marks: string[] = []) => {
    if (!value) return;
    const last = children.at(-1);
    if (last && last.marks.join() === marks.join()) last.text += value;
    else children.push({ _type: "span", _key: key(), text: value, marks });
  };
  let cursor = 0;
  for (const match of text.matchAll(INLINE)) {
    push(text.slice(cursor, match.index));
    if (match[1] !== undefined) {
      const href = safeHref(match[2]!);
      if (href) {
        const markKey = key();
        markDefs.push({ _type: "link", _key: markKey, href });
        push(match[1], [markKey]);
      } else {
        push(match[1]);
      }
    } else {
      push(match[3]!, ["strong"]);
    }
    cursor = match.index! + match[0].length;
  }
  push(text.slice(cursor));
  if (children.length === 0) children.push({ _type: "span", _key: key(), text: "", marks: [] });
  return { children, markDefs };
}

function textBlock(text: string, key: () => string, extra: Partial<PortableTextTextBlock> = {}): PortableTextTextBlock {
  return { _type: "block", _key: key(), style: "normal", ...inlineSpans(text, key), ...extra };
}

/** One section body (Markdown subset) as Portable Text blocks. */
export function markdownBodyToPortableText(body: string, key: () => string = keyMaker()): PortableTextBlock[] {
  const blocks: PortableTextBlock[] = [];
  for (const block of body.trim().split(/\n{2,}/)) {
    const lines = block.split("\n").filter((line) => line.trim());
    if (lines.length === 0) continue;
    const table = parseMarkdownTable(block);
    if (table) {
      const cell = (value: string, isHeader: boolean): TableCell => {
        const { children, markDefs } = inlineSpans(value, key);
        return { _type: "tableCell", _key: key(), content: children, markDefs, ...(isHeader ? { isHeader: true } : {}) };
      };
      blocks.push({
        _type: "table",
        _key: key(),
        hasHeaderRow: true,
        rows: [table.header, ...table.rows].map((row, index) => ({ _type: "tableRow", _key: key(), cells: row.map((value) => cell(value, index === 0)) })),
      });
      continue;
    }
    if (lines.every((line) => BULLET.test(line))) {
      for (const line of lines) blocks.push(textBlock(line.replace(BULLET, "$1").trim(), key, { listItem: "bullet", level: 1 }));
      continue;
    }
    if (lines.every((line) => NUMBERED.test(line))) {
      for (const line of lines) blocks.push(textBlock(line.replace(NUMBERED, "$1").trim(), key, { listItem: "number", level: 1 }));
      continue;
    }
    // Lines inside a paragraph stay together, with a line break between them (as <br> does in HTML).
    blocks.push(textBlock(lines.map((line) => line.trim()).join("\n"), key));
  }
  return blocks;
}

/** Each section's heading as an H2 (when it has one), then its body. */
export function sectionsToPortableText(sections: Array<{ heading: string; body: string }>): PortableTextBlock[] {
  const key = keyMaker();
  return sections.flatMap((section) => [
    ...(section.heading.trim()
      ? [{ _type: "block" as const, _key: key(), style: "h2" as const, children: [{ _type: "span" as const, _key: key(), text: section.heading.trim(), marks: [] }], markDefs: [] }]
      : []),
    ...markdownBodyToPortableText(section.body, key),
  ]);
}
