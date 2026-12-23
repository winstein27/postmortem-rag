# postmortem-rag

Ask questions about public incident postmortems and get answers grounded in cited sources. Documents flow through a queue-based ingestion pipeline with idempotent workers, and retrieval and answer quality are measured by an automated evaluation.

> **Status: work in progress.** The local stack (Postgres + pgvector, SQS-compatible queue with a dead-letter queue), configuration, queue client, and producer are in place, with tests. The worker polls the queue, downloads and extracts each page, splits it into chunks (`chunk-v1`), creates embeddings with Voyage, and stores the document and its chunks in Postgres idempotently (skipped when the content hash and pipeline version match; otherwise the chunks are replaced in one transaction), then acks the message. It backs off when the queue is unreachable and stops gracefully on SIGINT or SIGTERM. The database schema (`documents`, `chunks`, `pipeline_versions`) and a migration runner are in place. Vector search returns the 5 chunks nearest to a question (`npm run search`). `POST /ask` answers from those chunks with cited sources. A first manual check against the real LLM (4 questions with `npm run ask`, 2026-12-23) worked for a question about one incident and for an unanswerable one, but questions across incidents got partial lists (see [Known limitations](#known-limitations)). Evaluation is not built yet. See the [roadmap](#roadmap).

## Why

Postmortems are some of the best material for learning how real systems fail, but they are long and scattered. This project answers questions like these with short answers that cite the report and the passage each claim comes from, and says "I don't know" when the corpus does not cover the question:

- _Which outages were caused by a configuration change pushed globally?_
- _What caused the 18 November 2025 outage and how was it mitigated?_
- _What role did BGP play in past incidents?_

Version 1 uses a single source: the English postmortems on the [Cloudflare blog](https://blog.cloudflare.com/tag/post-mortem/).

## Architecture

```mermaid
flowchart LR
    U[data/urls.txt] --> P[Producer]
    P -->|1 message per URL| Q[(postmortem-ingest)]
    Q --> W[Worker]
    Q -.->|after 3 failed receives| D[(postmortem-ingest-dlq)]
    W -->|download, extract, chunk, embed| E[Embeddings API]
    W -->|upsert by content hash| DB[(Postgres + pgvector)]
    A[POST /ask] -->|embed the question| E
    A -->|vector search| DB
    A -->|answer with citations| L[LLM API]
```

**Ingestion**

1. The **producer** reads `data/urls.txt` and sends one message per postmortem URL to `postmortem-ingest`. It never downloads anything.
2. The **worker** receives a message, downloads the page, extracts the title, date, sections, and text, stores the extracted text, splits it into chunks, creates embeddings, and replaces the document's chunks in Postgres. It deletes the message only after everything succeeds.
3. If processing throws, the message is not deleted. It becomes visible again after the visibility timeout and is retried. After 3 receives it moves to `postmortem-ingest-dlq`, so permanent failures don't block the queue.

**Querying**

- **Vector search:** the question is embedded with the model of the chunks, and pgvector returns the 5 nearest chunks by cosine distance.
- **Answering:** `POST /ask` sends those chunks to the LLM as numbered excerpts and asks it to answer only from them, citing each claim as `[n]`. The response contains only the cited sources. When the excerpts do not answer the question, the API says so instead of guessing.
- **Hybrid search** (planned): vector similarity and Postgres full-text search, combined with reciprocal rank fusion (RRF). Postmortems are full of exact terms (BGP, 1.1.1.1, service names) that vector search alone tends to miss.
- **Providers behind an interface:** the LLM and embeddings providers can be swapped, including for a local model, without touching the rest of the code.

## Design decisions

| Decision                                               | Reason                                                                                                                                                                                                                            |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard queue, at-least-once delivery                 | A message can arrive more than once, so the worker must be **idempotent**: processing the same message twice must not duplicate data.                                                                                             |
| Idempotency by URL, content hash, and pipeline version | Reprocessing an unchanged postmortem is a no-op; a changed page or a changed pipeline replaces the document's chunks in one transaction. See [Idempotency](#idempotency).                                                         |
| Extracted text stored in Postgres                      | Chunking and embeddings can be redone without downloading the pages again, which keeps chunking experiments cheap.                                                                                                                |
| Visibility timeout 60 s                                | Worst case per message is about 40 s (page download 10 s, one embeddings call 30 s), with one message per receive. To be revisited with measured durations.                                                                       |
| `maxReceiveCount` 3                                    | Two retries for transient failures; permanent failures go to the DLQ.                                                                                                                                                             |
| Long polling (20 s)                                    | Avoids empty receives and busy loops.                                                                                                                                                                                             |
| Messages validated with a Zod schema                   | The queue is a system boundary. Each `SqsQueue` takes a schema, so a malformed message throws on receive and, after the retries, ends up in the DLQ.                                                                              |
| Page download limited to allowed hosts (planned)       | The queue is a system boundary, so the worker must not fetch whatever URL a message carries.                                                                                                                                      |
| SQS API locally via ElasticMQ                          | Same API as Amazon SQS with no account or token. Moving to real SQS only changes `SQS_ENDPOINT` and `SQS_QUEUE_URL`.                                                                                                              |
| Postgres + pgvector                                    | Vectors, full-text search, and metadata in one database, queried with SQL.                                                                                                                                                        |
| Plain SQL and numbered migration files, no ORM         | The queries that matter (vector search, full-text search, RRF) are SQL an ORM would not express anyway, and the schema has three tables.                                                                                          |
| Embeddings: Voyage `voyage-4-large`, 1024 dimensions   | Best retrieval quality in the Voyage 4 series, and the corpus fits the free tier. 1024 stays under the 2000-dimension limit of a pgvector HNSW index.                                                                             |
| Pipeline versions in their own table                   | Each version records its embeddings model and dimensions, so vectors of two models never mix under one version. The worker registers its version at startup, and the search reads only documents of the current version.          |
| Chunks by section, split at paragraphs                 | A section is usually one topic of the report. Sections over 500 tokens split into whole paragraphs, with up to 100 tokens of overlap. See [Chunking](#chunking).                                                                  |
| Exact vector search by cosine distance, no index       | With a few hundred chunks an exact scan takes milliseconds and misses nothing, so the evaluation measures the embeddings and not an approximate index.                                                                            |
| Top 5 chunks, with no cap per document                 | A question about one incident needs several chunks of the same post. The evaluation will show whether questions across incidents need a cap.                                                                                      |
| The LLM returns text with `[n]` markers, not JSON      | JSON would not make the citations correct, so they need checking either way, and plain text works with any model. Citations of excerpts that do not exist are removed and logged; an answer without a valid citation is an error. |

### Idempotency

The schema is in `migrations/`, and the logic in `src/ingest/ingest-document.ts` and `src/db/document-store.ts`:

- `documents` has one row per URL (unique), with the extracted title, dates, sections, and text, the content hash, and the pipeline version. `chunks` rows belong to a document.
- The **content hash** is a SHA-256 of all the extracted data that is stored (title, dates, sections), not of the raw HTML, which changes with every blog deploy. A change in the extraction code that changes its output also changes the hash, so it reprocesses the document on its own.
- **Dates are written as `'YYYY-MM-DD'` strings** (`date.toISOString().slice(0, 10)`) and read back as strings. `pg` sends a `Date` in the machine's local time zone, so a UTC-midnight date would be stored as the previous day west of UTC.
- The **pipeline version** is a row in `pipeline_versions` and changes whenever the chunking rules or the embeddings model change. Without it, reprocessing after such a change would be skipped, because the page content is the same.
- Same content hash and same pipeline version: the message is a no-op. Otherwise the worker deletes the document's chunks and inserts the new ones in a single transaction, so a changed page never leaves old chunks behind.
- The unique URL makes two workers that receive the same message at the same time converge on one document instead of duplicating it.

### Chunking

The rules are versioned (`chunk-v1`, in `src/ingest/chunk-page.ts`) and every version, with the reason for each rule, is recorded in [docs/pipeline-versions.md](docs/pipeline-versions.md):

- One chunk per section. A section over 500 tokens of content is split into whole paragraphs, and each chunk starts with up to 100 tokens from the end of the previous chunk (whole lines or sentences when possible) when it fits. A paragraph over 500 tokens is broken at line breaks, then sentence ends, then spaces.
- A section under 100 tokens joins its shorter neighbor when the result fits in 500.
- Each chunk has a prefix with the page title, the incident date, and the section title. The prefix is embedded with the content but stored apart from it (`chunks.embedding_prefix`), and the limits count the content only.
- Tokens are estimated as characters / 4 (`src/ingest/estimate-tokens.ts`), not counted with the model's tokenizer: chunk sizes are a retrieval choice, not an API limit, so an estimate is enough. Dense text (IP addresses, hashes, code) has more real tokens than the estimate.
- Chunk content is the section text verbatim: splitting keeps the original whitespace, including the indentation of code.

### Known limitations

- **Permanent failures are retried like transient ones.** A 404 or a malformed message is received 3 times before it reaches the DLQ, which takes about 3 minutes with a 60 s visibility timeout.
- **No DLQ tooling.** `npm run queue:stats` shows the DLQ count, but nothing inspects or redrives its messages yet.
- **The 40 s worst case is an estimate.** It assumes a single embeddings call per postmortem and ignores AWS SDK retries and database time. A long post that needs several embeddings calls can exceed it.
- **The visibility timeout assumes one message per receive.** `SqsQueue.receive` defaults to 10 messages; a worker that processes a batch in sequence would exceed the timeout on the later ones.
- **Extraction depends on the Cloudflare blog layout.** The article body is read from `.article-content`. If the layout changes, every page fails extraction and its message reaches the DLQ after 3 receives.
- **The migration runner is minimal.** Each file runs inside the runner's transaction, so a file cannot contain its own `BEGIN`/`COMMIT` or `CREATE INDEX CONCURRENTLY`. Applied files are not checksummed, so editing one goes unnoticed, and a file numbered below one already applied is applied out of order without a warning.
- **The incident date comes from the title only.** Posts whose title has no date, common among older postmortems, get no incident date.
- **Sentence ends are found by punctuation.** A paragraph over 500 tokens is broken after `.`, `?`, or `!` followed by a space, so abbreviations such as "e.g." or "U.S." also count as sentence ends. The pieces are packed back together, so this only matters when such a break falls at a chunk boundary.
- **A merged section keeps both titles only in `section_title`.** The content of the two sections is joined with a blank line, without the heading of the second one.
- **Sections are flat.** `h2` and `h3` headings both start a section, so an `h3` section loses the title of the `h2` above it.
- **Shutdown may outlast the stop timeout.** On SIGINT or SIGTERM the worker cancels a long poll or a backoff wait at once, but finishes the message in progress, which can take about 40 s. `docker stop` waits 10 s and ECS 30 s by default before a SIGKILL; a killed message is not lost, it comes back after the visibility timeout.
- **A valid citation is not proof.** The code checks that every `[n]` points to an excerpt the LLM received, not that the excerpt supports the claim. Measuring that needs the planned LLM-as-judge evaluation.
- **An empty corpus looks like an unanswerable question.** If no document of the current pipeline version is stored, `POST /ask` returns `answered: false` instead of an error.
- **A slow provider makes a slow request.** `POST /ask` can take about 70 s in the worst case: 10 s for the question's embedding and two attempts of 30 s at the LLM.
- **Lists across incidents can be incomplete.** A question such as "Which outages were caused by a configuration change?" is answered from 5 chunks only, so the answer can leave out matching incidents without saying so.
- **English only.** The postmortems, the questions, and the answers are all in English. The language of a question is not checked: one in another language is still searched, but retrieval is not evaluated for it, and the answer is meant to come back in English.
- **Bracketed numbers in a postmortem can look like citations.** If the model copies text such as `arr[1]` into its answer, the `[1]` is read as a citation of excerpt 1. The prompt reserves square brackets for citations, which makes this unlikely but not impossible.
- **Small corpus.** `data/urls.txt` holds 50 Cloudflare blog posts (2012 to 2026). Most are postmortems of Cloudflare's own incidents; a few describe how an external event (the Dyn DDoS, the .de DNSSEC failure, the Okta compromise, Heartbleed) affected Cloudflare. Fifty documents is still small for retrieval evaluation.

## Tech stack

Node.js 26 and TypeScript (strict, ESM) · Amazon SQS API (AWS SDK v3) with [ElasticMQ](https://github.com/softwaremill/elasticmq) locally · PostgreSQL 18 with [pgvector](https://github.com/pgvector/pgvector) · Zod for configuration, message, and request validation · [Fastify](https://fastify.dev/) for the query API · Voyage embeddings (`voyage-4-large`) · Claude (Sonnet 5.5) for the answers · [cheerio](https://cheerio.js.org/) for HTML extraction · Docker Compose · `node:test`.

## How this project is built

I build this project with an AI coding assistant (Claude Code). I own the design and the review: for the core pieces (the idempotent worker, chunking, retrieval, prompts, and the evaluation metrics) I make the design decisions and set the behaviors to test, approve the plan before any code is written, and review every diff before it is committed. The golden set questions and the error analysis of the results are written by hand.

## Getting started

Requirements: Node.js 26 (see `.nvmrc`) and Docker.

```bash
npm install
cp .env.example .env    # then set VOYAGE_API_KEY, and ANTHROPIC_API_KEY for the answers
npm run infra:up        # Postgres + pgvector on 5432, ElasticMQ (SQS API) on 9324
npm run db:migrate      # applies the pending files in migrations/
npm run smoke           # checks pgvector and sends/receives one message
npm run queue:stats     # message counts per queue, including the DLQ
```

```bash
npm run producer        # enqueue one message per URL in data/urls.txt
npm run worker          # download, chunk, embed, and store each postmortem (needs VOYAGE_API_KEY); Ctrl+C stops it after the current message
npm run search -- "What caused the outage?"  # print the 5 nearest chunks (needs VOYAGE_API_KEY)
npm run ask -- "What caused the outage?"     # answer with cited sources (also needs Anthropic credentials)
npm run api             # query API on http://127.0.0.1:3000 (same credentials); Ctrl+C stops it
```

```bash
curl http://127.0.0.1:3000/ask -H 'content-type: application/json' \
  -d '{"question": "What caused the 18 November 2025 outage?"}'
```

The response is `{ "answered", "answer", "sources": [{ "n", "title", "section", "url", "excerpt" }] }`, with only the cited sources. When the postmortems do not answer the question, `answered` is `false` and `answer` is `null`. Errors are `{ "error", "message" }`: 400 for an invalid question (1 to 500 characters), 502 when the LLM returns no usable answer, and 500 for anything else.

`npm run infra:down` stops the stack. Schema changes go in a new numbered file in `migrations/` (`NNNN_name.sql`), never in an applied one; `npm run db:migrate` applies each pending file in its own transaction and records it in `schema_migrations`. `docker/postgres/init.sql` only enables the vector extension, and runs only when the database volume is created, so after changing it, recreate the volume with `docker compose down -v`.

## Configuration

All configuration comes from environment variables, validated at startup by `src/config/env.ts`.

| Variable                                     | Description                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `DATABASE_URL`                               | Postgres connection string.                                                         |
| `AWS_REGION`                                 | AWS region. Defaults to `us-east-1`.                                                |
| `SQS_QUEUE_URL`                              | URL of the ingest queue.                                                            |
| `SQS_ENDPOINT`                               | ElasticMQ endpoint locally. Leave empty to use the real AWS SQS endpoint.           |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Any value works with ElasticMQ. In AWS, use an IAM role instead.                    |
| `VOYAGE_API_KEY`                             | Embeddings. Required by the worker, the API, `npm run search`, and `npm run ask`.   |
| `ANTHROPIC_API_KEY`                          | LLM, for the API and `npm run ask`. Leave empty to use an `ant auth login` profile. |
| `HOST`, `PORT`                               | Address of the query API. Defaults to `127.0.0.1` and `3000`.                       |

## Tests

```bash
npm run test:unit         # no Docker needed
npm run test:watch        # unit tests, rerun on save
npm run test:integration  # needs `npm run infra:up`
npm test                  # both
npm run typecheck
npm run format            # Prettier, default options; `format:check` only checks
npm run lint              # Oxlint, including type-aware rules such as no-floating-promises
```

CI (GitHub Actions) runs the format check, lint, typecheck, unit tests, and build on every push and pull request, and the integration tests in a separate job against the same Docker Compose stack.

Unit tests that make HTTP requests, such as the page download, run against a local `node:http` server, so they need no network access. The integration tests check, against ElasticMQ, that an unacknowledged message comes back after the visibility timeout and that a message moves to the DLQ after `maxReceiveCount` receives, and, each in a fresh database, that the migrations apply in order, rerun as a no-op, roll back a failing file, record a file atomically with applying it, and apply once when two runners start together. Schema tests check the vector dimension, the foreign keys and cascade, the unique URL and chunk position, that a chunk requires its embedding prefix and a positive token count, that a document requires its estimated input tokens and accepts null billed tokens, that token counts cannot be negative, and that a date round-trips as the same `'YYYY-MM-DD'` string. The chunking unit tests use a fake tokenizer that counts words, so every expected split can be checked by hand. The embeddings tests use a fake provider and a fake Voyage client, with no network. The document store tests run in a fresh database each: a new document with its chunks, replacing every chunk when the hash or pipeline version changes, no change when both match, a full rollback when a chunk fails, and one set of chunks when the same document is stored twice at once; pipeline version registration fails on another model or dimensions.

The vector search tests use simple vectors whose distances are known: order, ties, the limit, the pipeline version filter, and null fields. A pool test drops an idle connection and checks that the process survives. The citation parser, the prompt, the answer step, and the `POST /ask` route are unit tests over a fake search, a fake embeddings provider, and a fake LLM, including the error responses, which must not leak internal messages. No automated test calls Voyage or Anthropic.

## Project layout

```
.github/workflows/ci.yml     CI: format check, lint, typecheck, unit tests, and build; integration tests against the stack
docker/
  elasticmq/elasticmq.conf   ingest queue and DLQ (redrive policy)
  postgres/init.sql          enables the vector extension
data/urls.txt                postmortem URLs, one per line (texts are not committed)
docs/pipeline-versions.md    chunking rules and embeddings model of each pipeline version
migrations/                  numbered SQL migrations: documents, chunks, pipeline_versions; chunk prefix and token count; estimated and billed input tokens
src/
  config/env.ts              environment validation (Zod)
  queue/sqs-client.ts        SQS client: custom endpoint locally, AWS in production
  queue/sqs-queue.ts         send / receive / ack, and parse validated by a Zod schema
  ingest/ingest-message.ts   message schema: URL and trace ID
  ingest/ingest-publisher.ts sends ingest messages to the queue
  ingest/parse-url-list.ts   parses data/urls.txt, returning invalid URLs separately
  ingest/fetch-page.ts       downloads a page with a timeout; rejects non-2xx and non-HTML
  ingest/extracted-page.ts   ExtractedPage type: title, incident and publish dates, sections, text
  ingest/extract-page.ts     extracts a Cloudflare blog post from HTML (cheerio)
  ingest/chunk-page.ts       splits an extracted page into chunks (chunk-v1 rules)
  ingest/estimate-tokens.ts  estimates tokens as characters / 4
  ingest/content-hash.ts     SHA-256 of the extracted title, dates, and sections
  ingest/pipeline-version.ts current pipeline version: chunking version, model, dimensions
  ingest/ingest-document.ts  skips an unchanged document; otherwise chunks, embeds, and stores it
  embeddings/voyage-provider.ts  Voyage adapter: batches by API limits, 30 s timeout by default, no SDK retries
  embeddings/embeddings-provider.ts  provider interface; embedTexts checks vector count and dimensions
  llm/llm-provider.ts        LLM provider interface; errors for refused, truncated, and empty answers
  llm/claude-provider.ts     Claude adapter (Sonnet 5.5): server-side fallback on refusals, 30 s timeout, 1 retry
  db/pool.ts                 pg pool with pgvector types registered; `date` read as 'YYYY-MM-DD'; survives dropped idle connections
  db/migrate.ts              applies pending migrations, one transaction each, under an advisory lock
  db/pipeline-versions.ts    registers the worker's pipeline version; fails on another model or dimensions
  db/document-store.ts       upserts a document and replaces its chunks in one transaction
  db/chunk-search.ts         exact vector search by cosine distance, within one pipeline version
  retrieval/retrieve-chunks.ts  embeds a question and returns the 5 nearest chunks
  answer/prompt.ts           system prompt, no-answer sentence, and the message with the numbered excerpts
  answer/parse-answer.ts     extracts [n] citations, removes invalid ones, rejects an uncited answer
  answer/answer-question.ts  retrieves, asks the LLM, and returns the answer with its cited sources
  answer/create-answer-deps.ts  wires the real search, embeddings, and LLM (10 s timeout for the question's embedding)
  api/build-server.ts        POST /ask with Fastify: validation, response, and error codes
  server.ts                  starts the query API; graceful shutdown
  producer.ts                one message per URL in data/urls.txt
  worker.ts                  polls the queue; downloads, extracts, stores, and acks each message; graceful shutdown
scripts/                     smoke test, queue stats, and search and ask from the terminal
test/unit, test/integration, test/fakes (fake providers for tests)
```

## Evaluation (planned)

The goal is to measure the system, not just demo it.

- **Golden set:** 30 hand-written questions, each labeled with the correct postmortem and section. Five have no answer in the corpus, to check that the system admits it doesn't know.
- **Retrieval metrics:** hit rate@5 and MRR.
- **Answer metrics:** valid citations (every `[n]` points to a retrieved chunk) and correct refusals on the unanswerable questions. LLM-as-judge faithfulness comes in the full version, checked by hand on a sample.
- **Output:** a table in the terminal and a versioned results file. The README will compare vector-only and hybrid search.

`npm run eval` will run it. No results yet. The numbers will be reported only for a corpus of 50 or more postmortems (see [Known limitations](#known-limitations)).

## Roadmap

**Version 1**

- [x] Local stack: Postgres + pgvector, ElasticMQ with DLQ
- [x] Configuration, SQS client and queue wrapper, unit and integration tests
- [x] `data/urls.txt` with the Cloudflare postmortems
- [x] Producer
- [x] Worker: receive, download, extract, delete; failures reach the DLQ
- [x] Schema and migrations: `documents` (unique URL, content hash, pipeline version, extracted text), `chunks`, and `pipeline_versions`
- [x] Chunking (`chunk-v1`: by section, split at paragraphs over 500 tokens with up to 100 tokens of overlap), with tests
- [x] Embeddings and idempotent replace of a document's chunks
- [x] Vector search and `POST /ask` with citations (first end-to-end path)
- [x] Grow `data/urls.txt` to 50+ postmortems
- [ ] Golden set and `npm run eval`
- [ ] Hybrid search with RRF, compared against vector-only
- [ ] Hardening: host allowlist and response size limit on page download, structured logs with a trace ID from producer to worker (Pino)
- [x] CI on GitHub Actions: typecheck, unit and integration tests, and build on every push
- [x] Lint and formatting, checked in CI
- [ ] Results and limitations in this README

**Full version**

- [ ] Deploy on AWS with real SQS
- [ ] OpenTelemetry tracing from the API to the worker
- [ ] LLM-as-judge faithfulness
- [ ] Evaluation in CI
- [ ] DLQ inspection and redrive; no retries for permanent failures
- [ ] A second postmortem source ([danluu/post-mortems](https://github.com/danluu/post-mortems))

**Out of scope:** frontend, authentication, streaming, reranking, agents, fine-tuning.

## Data and rights

The repository stores only the code and the list of URLs. Postmortem texts are downloaded on the machine that runs the pipeline and are never committed. Answers quote short excerpts and link to the original post.

## License

The code is released under the [MIT License](LICENSE). The license does not cover the postmortems themselves, which belong to their authors.
