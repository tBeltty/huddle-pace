import "dotenv/config";
import { PrismaClient } from "../generated/prisma/client.js";
import { resolveDatabaseUrl } from "./databaseUrl.js";
import { rejectGeneralClientInsideTransactions, SerializedSqliteAdapter } from "./transactionGuard.js";

// Global singleton instance for Prisma Client in development/production
const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

/**
 * Builds the SQLite adapter. Existing rows store dates as Unix milliseconds; the adapter
 * defaults to ISO 8601 text, which SQLite never orders or compares correctly against integers.
 */
export function createSqliteAdapter(databaseUrl: string): SerializedSqliteAdapter {
  return new SerializedSqliteAdapter(
    { url: resolveDatabaseUrl(databaseUrl) },
    { timestampFormat: "unixepoch-ms" }
  );
}

function createClient(): PrismaClient {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set. Copy .env.example to .env or set it in the environment.");
  }
  return rejectGeneralClientInsideTransactions(
    new PrismaClient({ adapter: createSqliteAdapter(databaseUrl) })
  );
}

export const prisma = globalForPrisma.prisma || createClient();

// Ensure SQLite uses Write-Ahead Logging (WAL) for non-blocking concurrent reads and writes
prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL;").catch((err) => {
  console.warn("Failed to set SQLite WAL mode:", err);
});

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
