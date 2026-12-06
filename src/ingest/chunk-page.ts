import type { ExtractedPage } from "./extracted-page.js";

/** One chunk, ready to embed and store in `chunks`. */
export interface Chunk {
  /** Position within the document, from 0. */
  ordinal: number;
  /** Null when the section has no title. Merged sections join their titles with " / ". */
  sectionTitle: string | null;
  /** Page title, incident date, and section title; stored apart from the content. */
  embeddingPrefix: string;
  /** The section text only: what the LLM sees and what the limits apply to. */
  content: string;
  /** Tokens of `content`, not of the prefix. */
  tokenCount: number;
}

export interface ChunkOptions {
  /** Counts tokens; chunk-v1 uses `estimateTokens` (characters / 4). */
  countTokens: (text: string) => number;
  /** Most tokens of content in a chunk, unless a single word is larger. */
  maxTokens: number;
  /** A section with fewer tokens than this joins a neighbor. */
  minTokens: number;
  /** Most tokens repeated from the end of the previous chunk at the start of the next. */
  maxOverlapTokens: number;
}

/**
 * The chunking rules of this version. Changing any rule or number here means a new
 * version and a new entry in docs/pipeline-versions.md.
 */
export const CHUNKING = {
  version: "chunk-v1",
  maxTokens: 500,
  minTokens: 100,
  maxOverlapTokens: 100,
  description:
    "chunk-v1: one chunk per section. A section under 100 content tokens joins its " +
    "shorter neighbor (the previous one on a tie) when the result fits in 500. A section " +
    "over 500 is split into whole paragraphs; each chunk starts with up to 100 tokens " +
    "from the end of the previous chunk's last paragraph (whole lines, else whole " +
    "sentences, else words) when it fits. A paragraph over 500 is broken at line breaks, " +
    "then sentence ends, then spaces. Limits count content tokens only. Each chunk has a " +
    "prefix with the page title, incident date, and section title. Tokens are estimated " +
    "as characters / 4, rounded up.",
} as const;

/** The text sent to the embeddings model. */
export function embeddingInput(
  chunk: Pick<Chunk, "embeddingPrefix" | "content">,
): string {
  return `${chunk.embeddingPrefix}\n\n${chunk.content}`;
}

type Page = Pick<ExtractedPage, "title" | "incidentDate" | "sections">;

interface Section {
  title: string;
  content: string;
  tokens: number;
}

/**
 * A paragraph, or a piece of a broken one, with the whitespace that came before it in
 * the section. Joining units with their own separators gives back the original text.
 */
interface Unit {
  text: string;
  separator: string;
}

/** Joins two merged sections. */
const PARAGRAPH = "\n\n";

/** Paragraph boundaries: blank lines. Captured, so the exact whitespace is kept. */
const PARAGRAPHS = /(\n{2,})/;

/** How a paragraph over the limit is broken, from the coarsest boundary to the finest. */
const BREAKS = [
  /(\n)/, // lines: code blocks, tables, lists
  /(?<=[.?!])(\s+)/, // sentences
  /(\s+)/, // words
];

/**
 * Splits a page into chunks, following the rules in `CHUNKING`. Pure and deterministic:
 * the same page and options always give the same chunks.
 */
export function chunkPage(page: Page, options: ChunkOptions): Chunk[] {
  const sections = mergeSmallSections(
    page.sections
      .filter((section) => section.content.trim() !== "")
      .map((section) => ({
        title: section.title.trim(),
        content: section.content,
        tokens: options.countTokens(section.content),
      })),
    options,
  );

  const chunks: Chunk[] = [];
  for (const section of sections) {
    const embeddingPrefix = buildPrefix(page, section.title);
    const contents =
      section.tokens <= options.maxTokens
        ? [section.content]
        : splitSection(section.content, options);

    for (const content of contents) {
      chunks.push({
        ordinal: chunks.length,
        sectionTitle: section.title === "" ? null : section.title,
        embeddingPrefix,
        content,
        tokenCount: options.countTokens(content),
      });
    }
  }
  return chunks;
}

function buildPrefix(page: Page, sectionTitle: string): string {
  const lines = [`Title: ${page.title}`];
  if (page.incidentDate) {
    lines.push(
      `Incident date: ${page.incidentDate.toISOString().slice(0, 10)}`,
    );
  }
  if (sectionTitle !== "") {
    lines.push(`Section: ${sectionTitle}`);
  }
  return lines.join("\n");
}

/**
 * Joins each small section to its shorter neighbor (the previous one on a tie), only
 * when the result fits. Repeats from the start after every merge, so a merged section
 * that is still small can merge again, until no merge is possible.
 */
function mergeSmallSections(
  sections: Section[],
  { countTokens, minTokens, maxTokens }: ChunkOptions,
): Section[] {
  const result = [...sections];

  let merged = true;
  while (merged) {
    merged = false;

    for (let i = 0; i < result.length && !merged; i++) {
      const section = result[i];
      if (!section || section.tokens >= minTokens) continue;

      // Shorter neighbor first; the sort is stable, so the previous one wins a tie.
      const neighbors = [i - 1, i + 1]
        .filter((j) => j >= 0 && j < result.length)
        .sort((a, b) => (result[a]?.tokens ?? 0) - (result[b]?.tokens ?? 0));

      for (const j of neighbors) {
        const [first, second] =
          j < i ? [result[j], section] : [section, result[j]];
        if (!first || !second) continue;

        const content = `${first.content}${PARAGRAPH}${second.content}`;
        const tokens = countTokens(content);
        if (tokens > maxTokens) continue;

        const title = [first.title, second.title]
          .filter((t) => t !== "")
          .join(" / ");
        result.splice(Math.min(i, j), 2, { title, content, tokens });
        merged = true;
        break;
      }
    }
  }

  return result;
}

/** Splits a section over the limit into chunk contents. */
function splitSection(content: string, options: ChunkOptions): string[] {
  const units = splitKeepingSeparators(content, PARAGRAPHS, "").flatMap(
    (paragraph) => breakUnit(paragraph, 0, options),
  );
  return pack(units, options);
}

/**
 * Breaks a unit over the limit at the boundary of `BREAKS[level]`, going to finer
 * boundaries for any piece that is still too big. The first piece keeps the unit's
 * separator. A single word over the limit is returned as it is.
 */
function breakUnit(unit: Unit, level: number, options: ChunkOptions): Unit[] {
  const boundary = BREAKS[level];
  if (!boundary || options.countTokens(unit.text) <= options.maxTokens) {
    return [unit];
  }

  const pieces = splitKeepingSeparators(unit.text, boundary, unit.separator);
  if (pieces.length <= 1) {
    return breakUnit(unit, level + 1, options);
  }

  return pieces.flatMap((piece) => breakUnit(piece, level + 1, options));
}

/**
 * Splits text at a pattern with one capturing group (the separator), keeping each
 * separator with the piece after it. A blank piece is folded into the next separator,
 * so no whitespace is lost.
 */
function splitKeepingSeparators(
  text: string,
  pattern: RegExp,
  firstSeparator: string,
): Unit[] {
  const parts = text.split(pattern); // [piece, separator, piece, separator, piece, ...]
  const units: Unit[] = [];
  let separator = firstSeparator;

  for (let i = 0; i < parts.length; i += 2) {
    const piece = parts[i] ?? "";
    const next = parts[i + 1] ?? "";
    if (piece.trim() === "") {
      separator += piece + next;
      continue;
    }
    units.push({ text: piece, separator });
    separator = next;
  }
  return units;
}

/**
 * Packs units greedily into chunks of at most `maxTokens`. Each chunk after the first
 * starts with the tail of the previous chunk's last unit (see `overlapTail`), unless
 * that would not fit.
 */
function pack(units: Unit[], options: ChunkOptions): string[] {
  const { countTokens, maxTokens } = options;
  const chunks: string[] = [];
  let current: Unit[] = [];

  for (const unit of units) {
    const candidate = [...current, unit];
    const last = current.at(-1);

    if (!last || countTokens(join(candidate)) <= maxTokens) {
      current = candidate;
      continue;
    }

    chunks.push(join(current));
    const tail = overlapTail(last.text, 0, options);
    const withOverlap =
      tail === undefined ? undefined : [{ text: tail, separator: "" }, unit];
    current =
      withOverlap && countTokens(join(withOverlap)) <= maxTokens
        ? withOverlap
        : [unit];
  }

  if (current.length > 0) {
    chunks.push(join(current));
  }
  return chunks;
}

/**
 * The end of `text` that fits in `maxOverlapTokens`: the whole text when it fits, else
 * the longest run of trailing pieces at the boundary of `BREAKS[level]` (lines, then
 * sentences, then words). When not even the last piece fits, looks inside that piece at
 * the next, finer boundary. Undefined when the last word alone is over the cap. The
 * result is a verbatim slice of `text`.
 */
function overlapTail(
  text: string,
  level: number,
  options: ChunkOptions,
): string | undefined {
  const { countTokens, maxOverlapTokens } = options;
  if (countTokens(text) <= maxOverlapTokens) {
    return text;
  }

  const boundary = BREAKS[level];
  if (!boundary) {
    return undefined;
  }

  const pieces = splitKeepingSeparators(text, boundary, "");
  const last = pieces.at(-1);
  if (!last) {
    return undefined;
  }

  let tail = [last];
  for (let i = pieces.length - 2; i >= 0; i--) {
    const piece = pieces[i];
    if (!piece || countTokens(join([piece, ...tail])) > maxOverlapTokens) break;
    tail = [piece, ...tail];
  }

  return countTokens(join(tail)) <= maxOverlapTokens
    ? join(tail)
    : overlapTail(last.text, level + 1, options);
}

/** Joins units, dropping the separator of the first one. */
function join(units: Unit[]): string {
  return units
    .map((unit, index) =>
      index === 0 ? unit.text : `${unit.separator}${unit.text}`,
    )
    .join("");
}
