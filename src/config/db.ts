import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { dbConnectionString, dbTls } from '../lib/dbTls';
import { env } from './env';

// Prisma 7 has no query engine binary: the client talks to Postgres through a
// driver adapter, so the connection string is supplied here rather than in the
// schema. DATABASE_URL (the pooled connection) is right for the API; migrations
// use DIRECT_URL through prisma.config.ts.
//
// Three Prisma 6 defaults do not carry over to the adapter and are restored
// here rather than left to the driver:
//
//   - Pool size. Prisma sized its pool itself; the adapter uses pg's default of
//     10 and ignores Prisma's `connection_limit`/`pool_timeout` URL parameters.
//   - Connect timeout. Prisma supplied a finite one; pg's default is zero, so a
//     server that accepts TCP and then stalls leaves calls pending forever.
//   - TLS. Prisma's engine defaulted to sslmode=prefer; pg connects in
//     plaintext unless told otherwise.
const url = env.DATABASE_URL;
// When the policy overrides the URL, sslmode has to leave the URL too: pg lets
// the connection string win over the `ssl` option.
const connectionString = dbConnectionString(env.DB_SSL, url);

const adapter = new PrismaPg({
  connectionString,
  max: env.DB_POOL_MAX,
  // Without this a stalled handshake holds the request until the HTTP client
  // gives up, instead of surfacing as a database error the handler can answer.
  connectionTimeoutMillis: 10_000,
  ssl: dbTls(env.DB_SSL, url, env.NODE_ENV),
});

const prisma = new PrismaClient({
  adapter,
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

export default prisma;
