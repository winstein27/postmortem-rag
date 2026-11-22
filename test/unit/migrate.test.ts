import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pendingMigrations } from "../../src/db/migrate.js";

describe("pendingMigrations", () => {
  it("returns versions in file name order, whatever the input order", () => {
    const pending = pendingMigrations(
      ["0002_add_index.sql", "0001_create_tables.sql"],
      new Set(),
    );
    assert.deepEqual(pending, ["0001_create_tables", "0002_add_index"]);
  });

  it("skips versions already applied", () => {
    const pending = pendingMigrations(
      ["0001_create_tables.sql", "0002_add_index.sql"],
      new Set(["0001_create_tables"]),
    );
    assert.deepEqual(pending, ["0002_add_index"]);
  });

  it("returns nothing when every version is applied", () => {
    const pending = pendingMigrations(
      ["0001_create_tables.sql"],
      new Set(["0001_create_tables"]),
    );
    assert.deepEqual(pending, []);
  });

  it("ignores files that are not .sql", () => {
    const pending = pendingMigrations(
      ["README.md", ".DS_Store", "0001_create_tables.sql"],
      new Set(),
    );
    assert.deepEqual(pending, ["0001_create_tables"]);
  });

  it("throws on a .sql file that does not follow NNNN_name.sql", () => {
    assert.throws(
      () => pendingMigrations(["1_create_tables.sql"], new Set()),
      /Invalid migration file name "1_create_tables.sql"/,
    );
  });

  it("throws on two files with the same number", () => {
    assert.throws(
      () =>
        pendingMigrations(["0001_a.sql", "0001_b.sql"], new Set()),
      /Duplicate migration number 0001/,
    );
  });
});
