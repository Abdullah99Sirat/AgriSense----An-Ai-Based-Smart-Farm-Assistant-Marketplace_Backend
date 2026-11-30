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
    // variable. The placeholder only ever reaches generate. It points at port 1
    // deliberately: a misconfigured `migrate deploy` must fail immediately, not
    // wander into whatever Postgres happens to answer on 5432.
    url:
      process.env["DIRECT_URL"] ??
      process.env["DATABASE_URL"] ??
      "postgresql://unconfigured:unconfigured@127.0.0.1:1/unconfigured",
  },
});
