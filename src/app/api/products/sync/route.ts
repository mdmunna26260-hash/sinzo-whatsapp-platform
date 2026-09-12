import { handler, ok, fail } from '@/lib/server/api';
import { syncProducts, isSyncRunning } from '@/lib/products/sync';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const maxDuration = 300;
export const POST = handler(async ({ user, ip }) => {
  if (isSyncRunning()) return fail('A sync is already running', 409);
  const result = await syncProducts('manual');
  await audit({ userId: user.id, action: 'products.sync', entity: 'SyncRun', entityId: result.runId, meta: { ...result }, ip });
  return ok(result);
}, { roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 5, windowMs: 60_000 } });
