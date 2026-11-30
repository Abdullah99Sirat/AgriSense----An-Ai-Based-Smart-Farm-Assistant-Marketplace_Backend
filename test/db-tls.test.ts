import { describe, expect, it } from 'vitest';

import { dbTls } from '../src/lib/dbTls';

const PLAIN = 'postgresql://user:pass@db.example.com:5432/agrisense';
const TLS = `${PLAIN}?sslmode=require`;
const OFF = `${PLAIN}?sslmode=disable`;

/**
 * Prisma 6's engine defaulted to sslmode=prefer. The pg adapter does not, so the
 * policy has to be explicit — and DB_SSL has to win over the URL, or an operator
 * setting `disable` still negotiates TLS and one setting `require` is downgraded.
 */
describe('database TLS policy', () => {
  it('defers to the URL when it carries sslmode', () => {
    expect(dbTls('auto', TLS, 'production')).toBeUndefined();
    expect(dbTls('auto', OFF, 'production')).toBeUndefined();
  });

  it('requires TLS in production when the URL says nothing', () => {
    expect(dbTls('auto', PLAIN, 'production')).toEqual({ rejectUnauthorized: true });
  });

  it('leaves development plaintext when the URL says nothing', () => {
    expect(dbTls('auto', PLAIN, 'development')).toBeUndefined();
    expect(dbTls('auto', PLAIN, 'test')).toBeUndefined();
  });

  it('lets require override a URL that disables TLS', () => {
    expect(dbTls('require', OFF, 'development')).toEqual({ rejectUnauthorized: true });
    expect(dbTls('require', PLAIN, 'development')).toEqual({ rejectUnauthorized: true });
  });

  it('lets disable override a URL that requires TLS', () => {
    expect(dbTls('disable', TLS, 'production')).toBe(false);
    expect(dbTls('disable', PLAIN, 'production')).toBe(false);
  });
});
