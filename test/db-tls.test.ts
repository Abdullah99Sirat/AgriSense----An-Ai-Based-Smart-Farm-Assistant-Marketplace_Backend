import { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import { dbConnectionString, dbTls } from '../src/lib/dbTls';

const PLAIN = 'postgresql://user:pass@db.example.com:5432/agrisense';
const TLS = `${PLAIN}?sslmode=require`;
const OFF = `${PLAIN}?sslmode=disable`;

/**
 * Resolves the setting the way the adapter does: rewrite the URL, set the option,
 * hand both to pg, and read back what pg actually decided.
 *
 * Asserting `dbTls()`'s return value alone is not enough — pg's URL parser wins
 * over the `ssl` option whenever the connection string carries `sslmode`, so the
 * pair can be individually correct and still negotiate the wrong way.
 */
function resolved(mode: 'auto' | 'require' | 'disable', url: string, nodeEnv: string) {
  const client = new Client({
    connectionString: dbConnectionString(mode, url),
    ssl: dbTls(mode, url, nodeEnv),
  });
  // `connectionParameters` is where the driver stores what it actually resolved,
  // but it is not in pg's public typings — which is why it is read through a
  // narrow cast rather than treated as API.
  const { connectionParameters } = client as unknown as {
    connectionParameters: { ssl: unknown };
  };
  return connectionParameters.ssl;
}

describe('database TLS policy', () => {
  it('defers to the URL under auto', () => {
    expect(dbTls('auto', TLS, 'production')).toBeUndefined();
    expect(dbTls('auto', OFF, 'production')).toBeUndefined();
  });

  it('requires TLS in production when the URL says nothing', () => {
    expect(resolved('auto', PLAIN, 'production')).toEqual({ rejectUnauthorized: true });
  });

  it('leaves development plaintext when the URL says nothing', () => {
    expect(resolved('auto', PLAIN, 'development')).toBe(false);
    expect(resolved('auto', PLAIN, 'test')).toBe(false);
  });

  it('disable really disables against a URL that requires TLS', () => {
    expect(resolved('disable', TLS, 'production')).toBe(false);
    expect(resolved('disable', PLAIN, 'production')).toBe(false);
  });

  it('require really requires against a URL that disables TLS', () => {
    expect(resolved('require', OFF, 'production')).toEqual({ rejectUnauthorized: true });
    expect(resolved('require', PLAIN, 'development')).toEqual({ rejectUnauthorized: true });
  });

  it('rewriting the URL keeps the rest of the connection string', () => {
    const rewritten = dbConnectionString(
      'disable',
      'postgresql://user:pass@db.example.com:5432/agrisense?sslmode=require&application_name=api',
    );
    const parsed = new URL(rewritten);
    expect(parsed.searchParams.has('sslmode')).toBe(false);
    expect(parsed.searchParams.get('application_name')).toBe('api');
    expect(parsed.hostname).toBe('db.example.com');
    expect(parsed.pathname).toBe('/agrisense');
  });
});
