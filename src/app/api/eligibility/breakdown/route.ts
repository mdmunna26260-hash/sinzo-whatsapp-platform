import { handler, ok } from '@/lib/server/api';
import { eligibilityBreakdown } from '@/lib/whatsapp/eligibility';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async () => ok(await eligibilityBreakdown()));
