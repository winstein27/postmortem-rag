# Pipeline versions

A pipeline version fixes everything that shapes the stored chunks and their vectors: the chunking rules and the embeddings model. It is a row in `pipeline_versions`, and every document records the version it was processed with. Changing a chunking rule or number, the tokenizer, or the embeddings model means a new version and a new entry here, so evaluation results can be compared version by version.

Each entry records the rules, the reason for each one, and what changed since the previous version. Evaluation results are added once `npm run eval` exists.

## chunk-v1

- **Id:** `chunk-v1+voyage-4-large@1024` (the full id is registered by the worker once embeddings are in place)
- **Date:** 2026-11-29
- **Code:** `src/ingest/chunk-page.ts` (`CHUNKING`)
- **Tokenizer:** Voyage `voyage-4-large`, the same model as the embeddings, so a "token" means what the model sees
- **Embeddings:** Voyage `voyage-4-large`, 1024 dimensions
- **Changes:** first version. On 2026-11-29, before any chunk was stored, the overlap was capped at 100 tokens: it had been the whole last paragraph, up to 500 tokens, which made neighboring chunks nearly identical.

### Rules

| Rule | Value | Reason |
| --- | --- | --- |
| Unit of chunking | One section (an `h2` or `h3` and the text up to the next one) | A postmortem section is usually one topic (impact, timeline, root cause), so the chunk matches what a question asks about. |
| Size limit | 500 tokens of **content** | Small enough for a precise match, large enough to keep an explanation together. The prefix is not counted, so a long title does not shrink the content. |
| Section over the limit | Split into whole paragraphs, packed greedily up to the limit | Paragraphs are kept whole; a cut in the middle of a sentence hurts both retrieval and the quoted excerpt. A "paragraph" is text between blank lines: a paragraph, a list, a table, or a code block, except that a code block with blank lines inside splits at them. |
| Overlap | The end of the previous chunk's last paragraph, at most 100 tokens, is repeated at the start of the next chunk, only when it fits. A paragraph within 100 tokens is repeated whole; a longer one gives its trailing whole lines, else its trailing whole sentences, else its trailing words. No overlap when the last word alone is over 100 tokens | Keeps the context across the cut without making neighboring chunks, and their vectors, nearly identical, which a whole 400-token paragraph would. Starting at a line or sentence keeps the overlap readable. When it would push the chunk over the limit it is skipped instead of breaking the limit. |
| Paragraph over the limit | Broken at line breaks, then sentence ends (`.`, `?`, `!` followed by whitespace), then spaces; the pieces are packed like paragraphs, with the same overlap rule | Last resort: the coarsest boundary that fits is used, so code and tables break at lines and prose at sentences. Abbreviations such as "e.g." also count as sentence ends. |
| A single word over the limit | Kept whole as its own chunk, over the limit | Cutting inside a word (a long hash or URL) gives meaningless tokens. Voyage accepts far more than 500 tokens, so the call does not fail. |
| Small section | Under 100 content tokens: joins its shorter neighbor, the previous one on a tie, only if the result fits in 500 | A tiny section ("Conclusion", a one-line note) makes a weak vector alone. The shorter neighbor keeps the merged chunk small. Merging repeats until no merge is possible, so a merged section that is still small can merge again. |
| Merged section | Titles joined in order with `" / "` (`"Impact / Timeline"`); contents joined with a blank line | `chunks.section_title` holds one value; both titles stay in it and in the prefix. |
| Prefix | `Title: <page title>`, `Incident date: <YYYY-MM-DD>`, `Section: <section title>`, one per line | Gives each chunk the context a bare paragraph lacks (which incident, which part of the report). |
| Missing values | No incident date: the date line is left out, and the publish date is not used instead. Empty section title: the section line is left out and `section_title` is null | A wrong date is worse than none. |
| Storage | `chunks.embedding_prefix` and `chunks.content` apart; the embedded text is `prefix + "\n\n" + content`, never stored whole. `chunks.token_count` holds the content's tokens | No duplicated text. The LLM sees the content alone, and the token counts allow comparing chunk sizes between versions. |
| Whitespace | Kept verbatim: each piece keeps the whitespace that came before it in the section | The content is quoted to the LLM and shown as an excerpt, so it must match the source, including the indentation of code. |
| Blank sections | Skipped | `token_count` must be positive, and an empty chunk has nothing to retrieve. |

### Evaluation results

None yet.
