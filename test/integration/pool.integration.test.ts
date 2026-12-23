// Requires `npm run infra:up` (Postgres + pgvector on localhost:5432).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { env } from "../../src/config/env.js";
import { createPool } from "../../src/db/pool.js";

describe("createPool", () => {
  it("logs a dropped idle connection and opens a new one, instead of crashing the process", async (t) => {
    const logged = t.mock.method(console, "error", () => {});
    const pool = createPool(env.DATABASE_URL);
    const other = createPool(env.DATABASE_URL);
    try {
      const pid = async () => {
        const { rows } = await pool.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        return rows[0]?.pid;
      };
      const before = await pid();

      // What a Postgres restart does to a connection waiting in the pool.
      // Not events.once(), which adds its own "error" listener and would hide a missing one.
      const removed = new Promise((resolve) => pool.once("remove", resolve));
      await other.query("SELECT pg_terminate_backend($1)", [before]);
      await removed;

      const after = await pid();
      assert.ok(after);
      assert.notEqual(after, before);
      assert.equal(logged.mock.callCount(), 1);
    } finally {
      await pool.end();
      await other.end();
    }
  });
});
