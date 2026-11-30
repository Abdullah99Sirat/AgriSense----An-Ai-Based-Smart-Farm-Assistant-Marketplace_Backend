import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { env } from './env';

// Prisma 7 has no query engine binary: the client talks to Postgres through a
// driver adapter, so the connection string is supplied here rather than in the
// schema. DATABASE_URL (the pooled connection) is right for the API; migrations
// use DIRECT_URL through prisma.config.ts.
//
// Two Prisma 6 defaults do not carry over to the adapter and are restored here
// rather than left to the driver:
//
//   - Pool size. Prisma sized its pool itself; the adapter uses pg's default of
//     10 and ignores Prisma's `connection_limit`/`pool_timeout` URL parameters.
//   - TLS. Prisma's engine defaulted to sslmode=prefer; pg opens a plaintext
//     connection unless the URL says otherwise. A managed database that only
//     requires TLS would not complain, so the downgrade would be silent.
const url = env.DATABASE_URL;
const urlDecidesTls = /[?&]sslmode=/.test(url);
const tlsRequired = env.DB_SSL === 'require' || (env.DB_SSL === 'auto' && env.NODE_ENV === 'production');

const adapter = new PrismaPg({
  connectionString: url,
  max: env.DB_POOL_MAX,
  // Left undefined when the URL carries sslmode: pg reads the parameter, and
  // setting both would make the two disagree.
  ssl: urlDecidesTls || !tlsRequired ? undefined : { rejectUnauthorized: true },
});

const prisma = new PrismaClient({
  adapter,
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

export default prisma;
