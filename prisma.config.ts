// Prisma CLI configuration. Prisma 7 reads connection details here rather than
// from the schema, and no longer auto-loads .env, so dotenv is imported first.
import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Prisma 7 dropped automatic seeding; `prisma db seed` runs this.
    seed: "ts-node prisma/seed.ts",
  },
  datasource: {
    // Migrate needs a direct connection: DATABASE_URL points at the Supabase
    // pooler, which cannot hold the advisory locks migrations take.
    //
    // `prisma generate` never opens a connection, but the CLI resolves this at
    // load time, so a build stage with no environment would fail on an unset
    // variable. The placeholder only ever reaches generate; a migrate run with
    // no real URL fails loudly on connect rather than silently using it.
    url:
      process.env["DIRECT_URL"] ??
      process.env["DATABASE_URL"] ??
      "postgresql://localhost:5432/agrisense",
  },
});
