import { prisma } from '@/lib/prisma';
import { handler, ok, fail } from '@/lib/server/api';
export const runtime = 'nodejs';
export const GET = handler(async ({ params }) => {
  const conv = await prisma.conversation.findUnique({
    where: { id: params.id },
    include: {
      customer: { include: { tags: { include: { tag: true } }, orders: { take: 5, orderBy: { placedAt: 'desc' }, include: { items: true } }, interests: { take: 5, orderBy: { lastSeenAt: 'desc' }, include: { product: { select: { name: true, url: true } } } } } },
      product: { include: { images: { take: 1, orderBy: { position: 'asc' } }, variants: true } },
    },
  });
  if (!conv) return fail('Conversation not found', 404);
  return ok(conv);
});
