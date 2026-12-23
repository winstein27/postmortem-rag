import pg from "pg";
import pgvector from "pgvector/pg";
import { env } from "../config/env.js";

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    // Awaited by the pool before handing out the client; @types/pg types it as returning void
    // oxlint-disable-next-line typescript/no-misused-promises
    onConnect: async (client) => {
      // `date` columns come back as 'YYYY-MM-DD' strings. The default parser builds a Date at
      // local midnight, which shifts the day when converted to UTC. Write dates the same way:
      // `date.toISOString().slice(0, 10)`, never a Date, which pg sends in the local time zone.
      client.setTypeParser(pg.types.builtins.DATE, "text", (value) => value);
      await pgvector.registerTypes(client);
    },
  });
  // A connection waiting in the pool can be dropped by the server, e.g. on a restart.
  // Without a listener, Node.js treats the event as an uncaught error and exits. The
  // pool has already removed the connection, and the next query opens a new one.
  pool.on("error", (err) => {
    console.error("Idle database connection dropped:\n", err);
  });
  return pool;
}

export const pool = createPool(env.DATABASE_URL);
