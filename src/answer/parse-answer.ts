import { NO_ANSWER } from "./prompt.js";

export type ParsedAnswer =
  | { answered: false }
  | {
      answered: true;
      /** The answer without its invalid citations. */
      text: string;
      /** Excerpt numbers cited in the text, ascending, each once. */
      cited: number[];
      /** Cited numbers that match no excerpt, ascending, each once. */
      invalid: number[];
    };

/** The answer has no valid citation, so its claims cannot be checked. */
export class UncitedAnswerError extends Error {
  override name = "UncitedAnswerError";
  /** The LLM's text, unchanged. */
  readonly answer: string;

  constructor(answer: string) {
    super("The answer cites none of the excerpts");
    this.answer = answer;
  }
}

/**
 * One or more adjacent citations with the whitespace before them: " [1]", " [1][2]",
 * " [1, 2]". The whitespace goes away together with a group that has no valid number.
 */
const CITATIONS = /\s*\[\d+(?:,\s*\d+)*\](?:\s*\[\d+(?:,\s*\d+)*\])*/g;

/**
 * Reads the LLM's answer, given how many excerpts it received. Only the no-answer
 * sentence alone counts as "not answered"; with more text around it, the answer
 * needs a valid citation like any other.
 */
export function parseAnswer(text: string, chunkCount: number): ParsedAnswer {
  if (text.trim() === NO_ANSWER) {
    return { answered: false };
  }

  const cited = new Set<number>();
  const invalid = new Set<number>();
  const cleaned = text.replace(CITATIONS, (group) => {
    const valid: number[] = [];
    for (const digits of group.match(/\d+/g) ?? []) {
      const n = Number(digits);
      if (n >= 1 && n <= chunkCount) {
        valid.push(n);
        cited.add(n);
      } else {
        invalid.add(n);
      }
    }
    if (valid.length === 0) return "";
    const space = group.slice(0, group.indexOf("["));
    return space + valid.map((n) => `[${n}]`).join("");
  });

  if (cited.size === 0) {
    throw new UncitedAnswerError(text);
  }
  return {
    answered: true,
    text: cleaned.trim(),
    cited: ascending(cited),
    invalid: ascending(invalid),
  };
}

function ascending(numbers: Set<number>): number[] {
  return [...numbers].toSorted((a, b) => a - b);
}
