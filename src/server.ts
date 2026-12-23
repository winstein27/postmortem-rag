import { createAnswerDeps } from "./answer/create-answer-deps.js";
import { buildServer } from "./api/build-server.js";
import { env } from "./config/env.js";
import { pool } from "./db/pool.js";

const app = buildServer(createAnswerDeps(pool, env), { logger: true });

// close() stops accepting requests and waits for the ones in progress.
app.addHook("onClose", () => pool.end());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ host: env.HOST, port: env.PORT });
