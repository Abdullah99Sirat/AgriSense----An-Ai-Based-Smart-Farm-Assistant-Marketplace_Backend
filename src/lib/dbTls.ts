/**
 * TLS policy for the pg adapter.
 *
 * Prisma 6's engine defaulted to `sslmode=prefer`, so it encrypted whenever the
 * server offered it. The pg adapter opens a plaintext connection unless it is
 * told otherwise, which against a managed database is a silent downgrade rather
 * than an error — hence an explicit policy.
 *
 * `require` and `disable` are authoritative, including against a connection
 * string that says otherwise. That takes two steps, because pg's URL parser wins
 * over the `ssl` option whenever the URL carries `sslmode`: the parameter has to
 * be removed as well as the option set. Verified against pg directly — a URL with
 * `sslmode=require` and `ssl: false` resolves to `{}`, which is still TLS.
 */
export type DbSslMode = 'auto' | 'require' | 'disable';

export function dbTls(
  mode: DbSslMode,
  connectionString: string,
  nodeEnv: string,
): false | { rejectUnauthorized: boolean } | undefined {
  if (mode === 'disable') return false;
  if (mode === 'require') return { rejectUnauthorized: true };
  if (/[?&]sslmode=/.test(connectionString)) return undefined;
  return nodeEnv === 'production' ? { rejectUnauthorized: true } : undefined;
}

/**
 * Drops `sslmode` from the URL when the policy overrides it, so pg cannot
 * reassert the URL's setting over the explicit option.
 */
export function dbConnectionString(mode: DbSslMode, connectionString: string): string {
  if (mode === 'auto') return connectionString;
  const parsed = new URL(connectionString);
  parsed.searchParams.delete('sslmode');
  return parsed.toString();
}
