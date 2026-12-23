import type { RetrievedChunk } from "../db/chunk-search.js";
import type { LlmProvider } from "../llm/llm-provider.js";
import {
  retrieveChunks,
  type RetrievalDeps,
} from "../retrieval/retrieve-chunks.js";
import { parseAnswer } from "./parse-answer.js";
import { buildUserMessage, SYSTEM_PROMPT } from "./prompt.js";

/** Far above the 150 words of an answer, because the model's thinking counts too. */
const MAX_OUTPUT_TOKENS = 4096;

export interface AnswerDeps extends RetrievalDeps {
  llm: LlmProvider;
}

/** A cited chunk. `n` is its number in the answer's citations. */
export interface Source {
  n: number;
  chunk: RetrievedChunk;
}

export type Answer =
  | { answered: false }
  | {
      answered: true;
      text: string;
      /** Only the cited chunks, by ascending `n`. */
      sources: Source[];
      /** Numbers the LLM cited that match no excerpt, already removed from `text`. */
      invalidCitations: number[];
    };

/**
 * Answers a question from the retrieved chunks only. Not answered when the search
 * finds nothing (the LLM is not called) or when the LLM says the excerpts do not
 * answer it. Throws UncitedAnswerError for an answer without a valid citation;
 * embeddings, database, and LLM errors are rethrown unchanged.
 */
export async function answerQuestion(
  question: string,
  deps: AnswerDeps,
): Promise<Answer> {
  const chunks = await retrieveChunks(question, deps);
  if (chunks.length === 0) {
    return { answered: false };
  }

  const response = await deps.llm.generate({
    system: SYSTEM_PROMPT,
    user: buildUserMessage(question, chunks),
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  });
  const parsed = parseAnswer(response.text, chunks.length);
  if (!parsed.answered) {
    return { answered: false };
  }

  if (parsed.invalid.length > 0) {
    console.warn(
      `${response.model} cited excerpts that do not exist: ${parsed.invalid.join(", ")} (${chunks.length} sent).`,
    );
  }
  return {
    answered: true,
    text: parsed.text,
    // parseAnswer checked each number is between 1 and chunks.length.
    sources: parsed.cited.map((n) => ({ n, chunk: chunks[n - 1]! })),
    invalidCitations: parsed.invalid,
  };
}
