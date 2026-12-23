// Answers a question from the stored postmortems: npm run ask -- "What caused ...?"
import Anthropic from "@anthropic-ai/sdk";
import { VoyageAIClient } from "voyageai";
import { answerQuestion } from "../src/answer/answer-question.js";
import { env } from "../src/config/env.js";
import { PostgresChunkSearch } from "../src/db/chunk-search.js";
import { pool } from "../src/db/pool.js";
import { VoyageEmbeddingsProvider } from "../src/embeddings/voyage-provider.js";
import { currentPipelineVersion } from "../src/ingest/pipeline-version.js";
import { ClaudeLlmProvider } from "../src/llm/claude-provider.js";

const question = process.argv.slice(2).join(" ").trim();
if (!question) {
  throw new Error('Usage: npm run ask -- "your question"');
}
if (!env.VOYAGE_API_KEY) {
  throw new Error("VOYAGE_API_KEY is required to ask a question.");
}

const provider = new VoyageEmbeddingsProvider(
  new VoyageAIClient({ apiKey: env.VOYAGE_API_KEY }),
);

try {
  const answer = await answerQuestion(question, {
    search: new PostgresChunkSearch(pool),
    provider,
    pipelineVersion: currentPipelineVersion(provider),
    // Without a key, the SDK looks for an `ant auth login` profile.
    llm: new ClaudeLlmProvider(
      new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }),
    ),
  });
  if (answer.answered) {
    console.log(`${answer.text}\n`);
    for (const { n, chunk } of answer.sources) {
      console.log(
        `[${n}] ${chunk.title} (${chunk.sectionTitle ?? "no section"})\n    ${chunk.url}`,
      );
    }
  } else {
    console.log("The postmortems do not answer this question.");
  }
} finally {
  await pool.end();
}
