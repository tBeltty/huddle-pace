import "dotenv/config";
import { defineConfig } from "prisma/config";
import { resolveDatabaseUrl } from "./src/db/databaseUrl.js";

const databaseUrl = process.env.DATABASE_URL;

export default defineConfig({
  schema: "prisma/schema.prisma",
  // `prisma generate` runs without a database, so a missing URL is allowed here.
  datasource: databaseUrl ? { url: resolveDatabaseUrl(databaseUrl) } : undefined,
});
