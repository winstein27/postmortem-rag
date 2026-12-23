// Prints the chunks retrieved for a question: npm run search -- "What caused ...?"
import { VoyageAIClient } from "voyageai";
import { env } from "../src/config/env.js";
import { PostgresChunkSearch } from "../src/db/chunk-search.js";
import { pool } from "../src/db/pool.js";
import { VoyageEmbeddingsProvider } from "../src/embeddings/voyage-provider.js";
import { currentPipelineVersion } from "../src/ingest/pipeline-version.js";
import { retrieveChunks } from "../src/retrieval/retrieve-chunks.js";

const question = process.argv.slice(2).join(" ").trim();
if (!question) {
  throw new Error('Usage: npm run search -- "your question"');
}
if (!env.VOYAGE_API_KEY) {
  throw new Error("VOYAGE_API_KEY is required to search.");
}

const provider = new VoyageEmbeddingsProvider(
  new VoyageAIClient({ apiKey: env.VOYAGE_API_KEY }),
);

try {
  const chunks = await retrieveChunks(question, {
    search: new PostgresChunkSearch(pool),
    provider,
    pipelineVersion: currentPipelineVersion(provider),
  });
  if (chunks.length === 0) {
    console.log("No chunks found. Has the corpus been ingested?");
  }
  chunks.forEach((chunk, i) => {
    console.log(
      `[${i + 1}] ${chunk.distance.toFixed(4)}  ${chunk.title}\n` +
        `    ${chunk.sectionTitle ?? "(no section)"}\n` +
        `    ${chunk.url}`,
    );
  });
} finally {
  await pool.end();
}
