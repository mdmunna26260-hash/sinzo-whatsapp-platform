import { prisma } from '@/lib/prisma';
import { handler, ok } from '@/lib/server/api';
import { commerceHealth, commerceConfigured } from '@/lib/commerce/gateway';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async () => {
  const [health, synced, facts, lastSynced] = await Promise.all([
    commerceHealth(),
    prisma.customer.count({ where: { sourceSystem: { in: ['website', 'both'] } } }),
    prisma.purchaseFact.count(),
    prisma.customer.findFirst({ where: { syncedAt: { not: null } }, orderBy: { syncedAt: 'desc' }, select: { syncedAt: true } }),
  ]);
  return ok({
    configured: commerceConfigured(),
    source: health,
    projected: { customers: synced, purchaseFacts: facts, lastSyncAt: lastSynced?.syncedAt ?? null },
  });
});
