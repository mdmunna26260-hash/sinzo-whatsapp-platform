import { handler, ok, parsePaging } from '@/lib/server/api';
import { listProducts } from '@/lib/products/service';
import { prisma } from '@/lib/prisma';
export const runtime = 'nodejs';
export const GET = handler(async ({ req }) => {
  const { page, pageSize, q } = parsePaging(req);
  const url = new URL(req.url);
  const result = await listProducts({ page, pageSize, q, category: url.searchParams.get('category') ?? undefined, inStockOnly: url.searchParams.get('inStock') === '1' });
  const lastSync = await prisma.syncRun.findFirst({ orderBy: { startedAt: 'desc' } });
  return ok({ ...result, lastSync });
});
