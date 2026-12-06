import type { Message } from "@aws-sdk/client-sqs";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { env } from "./config/env.js";
import { extractPage } from "./ingest/extract-page.js";
import { fetchPage } from "./ingest/fetch-page.js";
import {
  ingestMessageSchema,
  type IngestMessage,
} from "./ingest/ingest-message.js";
import { sqsClient } from "./queue/sqs-client.js";
import { SqsQueue } from "./queue/sqs-queue.js";

/** Names a message in logs: its SQS MessageId, plus its traceId once the body is parsed. */
function describeMessage(message: Message, ingestMessage?: IngestMessage) {
  const id = message.MessageId ?? "(no id)";
  return ingestMessage ? `${id} (traceId ${ingestMessage.traceId})` : id;
}

export async function handler(message: Message, ingestMessage: IngestMessage) {
  const name = describeMessage(message, ingestMessage);
  console.log(`Processing message ${name}.`);

  const page = await fetchPage(ingestMessage.url);
  console.log(`Message ${name}: page downloaded.`);

  const _extractedPage = extractPage(page);
  console.log(`Message ${name}: page extracted.`);
}

export async function getMessage(
  queue: Pick<SqsQueue<IngestMessage>, "receive">,
  signal: AbortSignal,
): Promise<Message | undefined> {
  const [message] = await queue.receive({ maxMessages: 1, signal });

  if (!message) {
    console.log("No new message.");
    return;
  }

  return message;
}

export async function runWorker(
  queue: Pick<SqsQueue<IngestMessage>, "receive" | "parse" | "ack">,
  {
    signal,
    sleep,
  }: {
    signal: AbortSignal;
    sleep: typeof setTimeout;
  },
): Promise<void> {
  let errorWaitTime = 1_000;
  while (!signal.aborted) {
    let message: Message | undefined;

    try {
      message = await getMessage(queue, signal);
      errorWaitTime = 1_000;
    } catch (err) {
      if (signal.aborted) return;

      console.error(
        `Failed to receive from the queue, retrying in ${errorWaitTime} ms:`,
        err,
      );

      await sleep(errorWaitTime, undefined, { signal }).catch(() => undefined);

      errorWaitTime = Math.min(errorWaitTime * 2, 30_000);
    }

    if (!message) {
      continue;
    }

    // Parsed here, not in the handler, so the error log can name the traceId
    // when the body was valid.
    let ingestMessage: IngestMessage | undefined;
    try {
      ingestMessage = queue.parse(message);
      await handler(message, ingestMessage);
    } catch (err) {
      console.error(
        `Error processing message ${describeMessage(message, ingestMessage)}:\n`,
        err,
      );
      continue;
    }

    // Deleted only after the handler succeeds. A failed delete is logged
    // apart from processing errors: the work is done, but the message will
    // come back after the visibility timeout.
    const name = describeMessage(message, ingestMessage);
    try {
      await queue.ack(message);
    } catch (err) {
      console.error(`Failed to remove message ${name} from queue:\n`, err);
      continue;
    }

    console.log(`Message ${name} removed from queue.`);
  }
}

async function main() {
  const queue = new SqsQueue(sqsClient, env.SQS_QUEUE_URL, ingestMessageSchema);

  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());

  await runWorker(queue, { signal: controller.signal, sleep: setTimeout });

  console.log("Worker stopped.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
