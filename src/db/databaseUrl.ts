import path from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA_DIRECTORY = fileURLToPath(new URL("../../prisma/", import.meta.url));

/**
 * Turns a SQLite `file:` URL into an absolute one. Relative paths start at the
 * prisma/ directory and connection parameters are dropped, so a DATABASE_URL
 * written for Prisma 6 keeps opening the same database file.
 */
export function resolveDatabaseUrl(databaseUrl: string): string {
  const [filePath] = databaseUrl.replace(/^file:/, "").split("?");
  return `file:${path.resolve(SCHEMA_DIRECTORY, filePath)}`;
}
