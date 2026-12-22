import { handler, ok, fail } from '@/lib/server/api';
import { prisma } from '@/lib/prisma';
import { setDefaultAccount } from '@/lib/whatsapp/manager';
import { audit } from '@/lib/logger';

export const runtime = 'nodejs';
export const POST = handler(async ({ params, user, ip }) => {
  const account = await prisma.whatsAppAccount.findUnique({ where: { id: params.id } });
  if (!account || !account.isActive) return fail('WhatsApp account not found', 404);
  await setDefaultAccount(account.id);
  await audit({ userId: user.id, action: 'whatsapp.account_default', entity: 'WhatsAppAccount', entityId: account.id, ip });
  return ok({ accountId: account.id, isDefault: true });
}, { roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 10, windowMs: 60_000 } });
