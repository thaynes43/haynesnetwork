// e2e seed (DESIGN-056 D-09) — give an EXISTING user a role that includes Integrations but not Books, through the
// @hnet/domain single writers (never a direct table write). Run as a tsx SUBPROCESS, like seed-connections.ts.
//
//   DATABASE_URL=… tsx e2e/support/seed-book-reader.ts <email>
import { getPool } from '@hnet/db';
import { assignRole, createRole, setSectionPermission } from '@hnet/domain';

async function main(): Promise<void> {
  const email = process.argv[2];
  const { rows } = await getPool().query<{ id: string }>(
    'SELECT id FROM users WHERE lower(email) = lower($1)',
    [email],
  );
  const userId = rows[0]?.id;
  if (!userId) throw new Error(`seed-book-reader: no user ${email} (sign the persona in first)`);
  const { roleId } = await createRole({
    name: 'Book Reader',
    description: 'Integrations only',
    appIds: [],
    actorId: null,
  });
  await setSectionPermission({
    roleId,
    sectionId: 'integrations',
    level: 'read_only',
    actorId: null,
  });
  await assignRole({ userId, toRoleId: roleId, initiator: { id: null, kind: 'system' } });
}

main()
  .then(async () => {
    await getPool().end();
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error('[seed-book-reader] failed:', error);
    process.exit(1);
  });
