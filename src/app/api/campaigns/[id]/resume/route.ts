import { handler, ok } from '@/lib/server/api';
import { resumeCampaign } from '@/lib/marketing/campaigns';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const maxDuration = 300;
export const POST = handler(async ({ params, user, ip }) => {
  const result = await resumeCampaign(params.id);
  await audit({ userId: user.id, action: 'campaign.resume', entity: 'Campaign', entityId: params.id, ip });
  return ok(result);
}, { roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 20, windowMs: 60_000 } });
