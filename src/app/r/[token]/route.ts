import { redirect } from 'next/navigation';
import { resolveTrackedLink } from '@/lib/marketing/attribution';
import { env } from '@/lib/env';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Public campaign link redirect. The token is opaque, so no customer data is
 * exposed in the URL (spec §21). Unknown tokens fall back to the storefront
 * rather than showing an error to a customer.
 */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const resolved = await resolveTrackedLink(token, req.headers.get('user-agent'));
  redirect(resolved?.url ?? env().SINZO_SITE_URL);
}
