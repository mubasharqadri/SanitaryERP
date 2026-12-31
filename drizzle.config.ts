import { defineConfig } from "drizzle-kit";

/*
 * Migrations run against ONE tenant database at a time (each customer
 * has a separate database). Point DATABASE_URL at the target tenant:
 *   DATABASE_URL=postgresql://… npx drizzle-kit migrate
 */
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
