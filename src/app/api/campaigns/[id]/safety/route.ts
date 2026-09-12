import { handler, ok } from '@/lib/server/api';
import { campaignSafetyCheck } from '@/lib/marketing/campaigns';
export const runtime = 'nodejs';
/** Pre-launch review: audience, exclusions, final recipients, warnings. */
export const GET = handler(async ({ params }) => ok(await campaignSafetyCheck(params.id)), { roles: ['OWNER', 'ADMIN'] });
