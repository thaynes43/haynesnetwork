// e2e seed (DESIGN-056 D-09, ADR-128) — give an EXISTING user a one-format Book List request, the shape a request
// had before ADR-128, through the single writer (`insertBookRequest`, never a direct table write). Run as a tsx
// SUBPROCESS, like seed-book-reader.ts.
//
//   DATABASE_URL=… tsx e2e/support/seed-list-request.ts <email> <workKey> <ebook|audiobook> <title> <author>
import { db, getPool } from '@hnet/db';
import { insertBookRequest } from '@hnet/domain';

async function main(): Promise<void> {
  const [email, workKey, format, title, author] = process.argv.slice(2);
  if (!email || !workKey || (format !== 'ebook' && format !== 'audiobook') || !title || !author)
    throw new Error(
      'usage: seed-list-request <email> <workKey> <ebook|audiobook> <title> <author>',
    );
  const { rows } = await getPool().query<{ id: string }>(
    'SELECT id FROM users WHERE lower(email) = lower($1)',
    [email],
  );
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`seed-list-request: no user ${email} (sign the persona in first)`);
  await db.transaction((tx) =>
    insertBookRequest(
      tx,
      {
        writer: 'e2e-seed',
        reason: 'list_want_minted',
        detail: { authors: [author], coverId: null },
        actor: 'user',
        actorUserId: userId,
      },
      {
        origin: 'list',
        listUserId: userId,
        listWorkKey: workKey,
        listFormat: format,
        title,
        author,
        ebookStatus: format === 'ebook' ? 'requested' : 'landed',
        audioStatus: format === 'audiobook' ? 'requested' : 'landed',
      },
    ),
  );
}

main()
  .then(async () => {
    await getPool().end();
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error('[seed-list-request] failed:', error);
    process.exit(1);
  });
