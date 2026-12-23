import Anthropic from "@anthropic-ai/sdk";
import type pg from "pg";
import { VoyageAIClient } from "voyageai";
import type { Env } from "../config/env.js";
import { PostgresChunkSearch } from "../db/chunk-search.js";
import { VoyageEmbeddingsProvider } from "../embeddings/voyage-provider.js";
import { currentPipelineVersion } from "../ingest/pipeline-version.js";
import { ClaudeLlmProvider } from "../llm/claude-provider.js";
import type { AnswerDeps } from "./answer-question.js";

/** Someone is waiting for the answer, and a question is one short text. */
const QUESTION_EMBEDDING_TIMEOUT_SECONDS = 10;

/** The real search, embeddings, and LLM. Fails without VOYAGE_API_KEY. */
export function createAnswerDeps(
  pool: pg.Pool,
  env: Pick<Env, "VOYAGE_API_KEY" | "ANTHROPIC_API_KEY">,
): AnswerDeps {
  if (!env.VOYAGE_API_KEY) {
    throw new Error("VOYAGE_API_KEY is required to answer questions.");
  }
  const provider = new VoyageEmbeddingsProvider(
    new VoyageAIClient({ apiKey: env.VOYAGE_API_KEY }),
    { timeoutSeconds: QUESTION_EMBEDDING_TIMEOUT_SECONDS },
  );
  return {
    search: new PostgresChunkSearch(pool),
    provider,
    pipelineVersion: currentPipelineVersion(provider),
    // Without a key, the SDK looks for an `ant auth login` profile on the first request.
    llm: new ClaudeLlmProvider(
      new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }),
    ),
  };
}
