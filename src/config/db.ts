import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { env } from './env';

// Prisma 7 has no query engine binary: the client talks to Postgres through a
// driver adapter, so the connection string is supplied here rather than in the
// schema. DATABASE_URL (the pooled connection) is right for the API; migrations
// use DIRECT_URL through prisma.config.ts.
const adapter = new PrismaPg({ connectionString: env.DATABASE_URL });

const prisma = new PrismaClient({
  adapter,
  log: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

export default prisma;
