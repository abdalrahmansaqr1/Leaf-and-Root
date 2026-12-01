import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Migrations need the owner; the API's DATABASE_URL is a least-privilege runtime role (DEPLOYMENT.md §7).
    url: process.env.MIGRATION_DATABASE_URL || env("DATABASE_URL"),
  },
});
