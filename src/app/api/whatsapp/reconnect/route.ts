import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { reconnectAccount, getStatus } from '@/lib/whatsapp/manager';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
const schema = z.object({ accountId: z.string().optional() });
export const POST = handler(async ({ user, body, ip }) => {
  await reconnectAccount(body.accountId);
  await audit({ userId: user.id, action: 'whatsapp.reconnect', entity: 'WhatsAppAccount', entityId: body.accountId, ip });
  await new Promise((r) => setTimeout(r, 1200));
  return ok(await getStatus(body.accountId));
}, { schema, roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 10, windowMs: 60_000 } });
