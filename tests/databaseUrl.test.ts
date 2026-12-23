import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { resolveDatabaseUrl } from "../src/db/databaseUrl.js";

const schemaDirectory = path.resolve(import.meta.dirname, "../prisma");

describe("resolveDatabaseUrl", () => {
  test("resolves relative paths from the prisma directory", () => {
    assert.equal(resolveDatabaseUrl("file:./dev.db"), `file:${schemaDirectory}/dev.db`);
    assert.equal(resolveDatabaseUrl("file:../data/dev.db"), `file:${path.dirname(schemaDirectory)}/data/dev.db`);
  });

  test("keeps absolute paths", () => {
    assert.equal(resolveDatabaseUrl("file:/var/lib/app/app.db"), "file:/var/lib/app/app.db");
  });

  test("drops connection parameters instead of making them part of the file name", () => {
    assert.equal(resolveDatabaseUrl("file:./dev.db?connection_limit=1"), `file:${schemaDirectory}/dev.db`);
  });
});
