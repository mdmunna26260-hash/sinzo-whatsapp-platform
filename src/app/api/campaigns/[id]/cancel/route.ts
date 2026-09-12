import { handler, ok } from '@/lib/server/api';
import { cancelCampaign } from '@/lib/marketing/campaigns';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const maxDuration = 300;
export const POST = handler(async ({ params, user, ip }) => {
  const result = await cancelCampaign(params.id);
  await audit({ userId: user.id, action: 'campaign.cancel', entity: 'Campaign', entityId: params.id, ip });
  return ok(result);
}, { roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 20, windowMs: 60_000 } });
