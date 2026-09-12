import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { saveCloudCredentials, getDefaultAccount, connectAccount, getStatus } from '@/lib/whatsapp/manager';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
const schema = z.object({
  accountId: z.string().optional(),
  phoneNumberId: z.string().min(3),
  wabaId: z.string().optional(),
  accessToken: z.string().min(10),
  verifyToken: z.string().optional(),
});
/** Store official Cloud API credentials (encrypted) and switch the transport. */
export const POST = handler(async ({ user, body, ip }) => {
  const accountId = body.accountId ?? (await getDefaultAccount()).id;
  await saveCloudCredentials(accountId, body);
  await audit({ userId: user.id, action: 'whatsapp.cloud_configured', entity: 'WhatsAppAccount', entityId: accountId, ip });
  await connectAccount(accountId);
  return ok(await getStatus(accountId));
}, { schema, roles: ['OWNER', 'ADMIN'] });
