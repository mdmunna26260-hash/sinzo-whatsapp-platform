import { handler, ok, fail } from '@/lib/server/api';
import { syncCommerceData } from '@/lib/commerce/sync';
import { commerceConfigured } from '@/lib/commerce/gateway';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Pull the latest website customers/orders into the CRM projection.
 * Read-only towards the ecommerce database.
 */
export const POST = handler(
  async ({ user, ip }) => {
    if (!commerceConfigured()) return fail('COMMERCE_DATABASE_URL is not configured', 400);
    const result = await syncCommerceData();
    await audit({ userId: user.id, action: 'commerce.sync', entity: 'Customer', meta: result as unknown as Record<string, unknown>, ip });
    return ok(result);
  },
  { roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 5, windowMs: 60_000 } },
);
