import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { commitImport } from '@/lib/marketing/contacts';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const maxDuration = 300;
const schema = z.object({
  defaultTags: z.array(z.string().trim().min(1).max(50)).max(50).default([]),
  consentConfirmed: z.boolean().default(false),
  consentSource: z.string().trim().max(200).optional(),
});
/** Explicit second step: write previewed contacts to the database. No sending. */
export const POST = handler(async ({ params, body, user, ip }) => {
  const result = await commitImport(params.id, body);
  await audit({ userId: user.id, action: 'contacts.import_commit', entity: 'ContactImport', entityId: params.id, meta: result, ip });
  return ok(result);
}, { schema, roles: ['OWNER', 'ADMIN'] });
