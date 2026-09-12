import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { connectAccount, getStatus } from '@/lib/whatsapp/manager';
import { bootstrap } from '@/lib/server/bootstrap';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
const schema = z.object({ accountId: z.string().optional() });
export const POST = handler(async ({ user, body, ip }) => {
  await bootstrap();
  await connectAccount(body.accountId);
  await audit({ userId: user.id, action: 'whatsapp.connect', entity: 'WhatsAppAccount', entityId: body.accountId, ip });
  // Give the socket a moment so the first QR is usually ready on return.
  await new Promise((r) => setTimeout(r, 1200));
  return ok(await getStatus(body.accountId));
}, { schema, roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 10, windowMs: 60_000 } });
