import type { ChunkSearch, RetrievedChunk } from "../../src/db/chunk-search.js";

/** In-memory ChunkSearch: records its arguments, then returns `result` or throws `error`. */
export class FakeChunkSearch implements ChunkSearch {
  result: RetrievedChunk[] = [];
  error: Error | undefined;
  readonly calls: {
    embedding: number[];
    pipelineVersion: string;
    limit: number;
  }[] = [];

  async nearest(
    embedding: number[],
    pipelineVersion: string,
    limit: number,
  ): Promise<RetrievedChunk[]> {
    this.calls.push({ embedding, pipelineVersion, limit });
    if (this.error) throw this.error;
    return this.result;
  }
}
