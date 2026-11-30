/**
 * Chooses the TLS setting handed to the pg adapter.
 *
 * Prisma 6's engine defaulted to `sslmode=prefer`, so it encrypted whenever the
 * server offered it. The pg adapter opens a plaintext connection unless it is
 * told otherwise, which against a managed database is a silent downgrade rather
 * than an error — hence an explicit policy.
 *
 * `require` and `disable` are authoritative, including against a connection
 * string that says otherwise: an operator who sets `disable` should not still
 * negotiate TLS because the URL mentions sslmode, and one who sets `require`
 * should not be downgraded by `sslmode=disable` in the URL. `auto` defers to the
 * URL when it carries sslmode, and otherwise requires TLS in production.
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
