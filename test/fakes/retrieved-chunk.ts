import type { RetrievedChunk } from "../../src/db/chunk-search.js";

/** A synthetic search result; `overrides` sets what a test is about. */
export function retrievedChunk(
  overrides: Partial<RetrievedChunk> = {},
): RetrievedChunk {
  return {
    chunkId: "1",
    url: "https://blog.example.com/widget-outage",
    title: "Widget outage on March 3, 2025",
    incidentDate: "2025-03-03",
    publishedDate: "2025-03-04",
    ordinal: 0,
    sectionTitle: "Cause",
    content: "A widget failed.",
    distance: 0.4,
    ...overrides,
  };
}
