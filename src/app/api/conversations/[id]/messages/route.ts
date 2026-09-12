import { prisma } from '@/lib/prisma';
import { handler, ok, parsePaging } from '@/lib/server/api';
import { markConversationRead } from '@/lib/bot/conversation-service';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async ({ params, req }) => {
  const { pageSize, skip } = parsePaging(req, 50);
  const items = await prisma.message.findMany({
    where: { conversationId: params.id },
    orderBy: { createdAt: 'desc' },
    skip, take: pageSize,
    include: { agent: { select: { name: true } } },
  });
  if (new URL(req.url).searchParams.get('markRead') === '1') await markConversationRead(params.id);
  const total = await prisma.message.count({ where: { conversationId: params.id } });
  return ok({ items: items.reverse(), total, hasMore: skip + items.length < total });
});
