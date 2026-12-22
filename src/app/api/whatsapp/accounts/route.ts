import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { createQrAccount, listAccounts } from '@/lib/whatsapp/manager';
import { audit } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async () => ok(await listAccounts()), { roles: ['OWNER', 'ADMIN'] });

const schema = z.object({ label: z.string().trim().min(2).max(80) });
export const POST = handler(async ({ body, user, ip }) => {
  const account = await createQrAccount(body.label);
  await audit({ userId: user.id, action: 'whatsapp.account_created', entity: 'WhatsAppAccount', entityId: account.id, meta: { label: account.label }, ip });
  return ok({ accountId: account.id, label: account.label, provider: account.provider, isDefault: account.isDefault }, { status: 201 });
}, { schema, roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 10, windowMs: 60_000 } });
