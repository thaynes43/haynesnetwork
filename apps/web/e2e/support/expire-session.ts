// Time travel only the current browser's session in the disposable Playwright database.
// As with seed-ledger, run under tsx to load the database package.
import { getPool } from '@hnet/db';
import { readRuntimeEnv } from './env';

async function expireSession() {
  const { DATABASE_URL } = readRuntimeEnv();
  const db = new URL(DATABASE_URL);
  if (db.hostname !== '127.0.0.1' || db.pathname !== '/hnet_test') {
    throw new Error('Expected embedded Playwright database');
  }
  process.env.DATABASE_URL = DATABASE_URL;
  const pool = getPool();
  try {
    const result = await pool.query(
      `UPDATE session SET expires_at = now() - interval '1 minute' WHERE id = $1 AND expires_at > now()`,
      [process.argv[2]],
    );
    if (result.rowCount !== 1) throw new Error('Expected one live fixture session');
  } finally {
    await pool.end();
  }
}

void expireSession();
