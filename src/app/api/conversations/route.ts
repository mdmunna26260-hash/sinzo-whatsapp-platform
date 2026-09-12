import { prisma } from '@/lib/prisma';
import { handler, ok, parsePaging } from '@/lib/server/api';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Paginated conversation list — never loads all conversations at once. */
export const GET = handler(async ({ req }) => {
  const { page, pageSize, skip, take, q } = parsePaging(req, 25);
  const url = new URL(req.url);
  const status = url.searchParams.get('status');
  const mode = url.searchParams.get('mode');
  const where = {
    ...(status && status !== 'ALL' ? { status: status as never } : {}),
    ...(mode && mode !== 'ALL' ? { mode: mode as never } : {}),
    ...(url.searchParams.get('unread') === '1' ? { unreadCount: { gt: 0 } } : {}),
    ...(q ? { customer: { OR: [{ name: { contains: q, mode: 'insensitive' as const } }, { phone: { contains: q } }] } } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.conversation.findMany({
      where, skip, take, orderBy: { lastMessageAt: 'desc' },
      include: {
        customer: { select: { id: true, name: true, phone: true, optedOut: true, totalOrders: true, tags: { include: { tag: true } } } },
        product: { select: { id: true, name: true } },
      },
    }),
    prisma.conversation.count({ where }),
  ]);
  return ok({ items, total, page, pageSize, pages: Math.ceil(total / pageSize) });
});
