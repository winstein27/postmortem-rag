/**
 * Estimates tokens as characters / 4, rounded up: the usual ratio for English text.
 * Not the embeddings model's tokenizer: dense text (IP addresses, hashes, code) has
 * more real tokens than this. Good enough for chunk sizes, which are a retrieval
 * choice, not an API limit. Changing this formula means a new pipeline version.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
