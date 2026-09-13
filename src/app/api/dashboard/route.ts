import { prisma } from '@/lib/prisma';
import { handler, ok } from '@/lib/server/api';
import { getStatus } from '@/lib/whatsapp/manager';
import { queueStats, startOfToday } from '@/lib/marketing/queue';
import { getSettings } from '@/lib/bot/settings';
import { bootstrap } from '@/lib/server/bootstrap';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async () => {
  await bootstrap();
  const today = startOfToday();
  const [
    whatsapp, settings, queue,
    activeConversations, pendingConversations, humanConversations,
    newCustomersToday, totalCustomers, messagesToday, ordersToday, revenueToday,
    optedOut, products, recent, campaignsActive,
    lastSync, websiteCustomers, previousCustomers, campaignOrders, campaignRevenueAgg,
  ] = await Promise.all([
    getStatus(),
    getSettings(),
    queueStats(),
    prisma.conversation.count({ where: { status: { in: ['OPEN', 'PENDING', 'HUMAN_REQUIRED'] } } }),
    prisma.conversation.count({ where: { unreadCount: { gt: 0 } } }),
    prisma.conversation.count({ where: { mode: 'HUMAN' } }),
    prisma.customer.count({ where: { createdAt: { gte: today } } }),
    prisma.customer.count(),
    prisma.message.count({ where: { createdAt: { gte: today } } }),
    prisma.order.count({ where: { placedAt: { gte: today } } }),
    prisma.order.aggregate({ where: { placedAt: { gte: today } }, _sum: { total: true } }),
    prisma.customer.count({ where: { optedOut: true } }),
    prisma.product.count({ where: { isActive: true } }),
    prisma.conversation.findMany({
      take: 8, orderBy: { lastMessageAt: 'desc' },
      include: { customer: { select: { name: true, phone: true } } },
    }),
    prisma.campaign.count({ where: { status: { in: ['RUNNING', 'SCHEDULED'] } } }),
    // Kept in the same wave: on a remote database every extra round trip costs
    // a full RTT, so the dashboard must issue all of its reads concurrently.
    prisma.syncRun.findFirst({ orderBy: { startedAt: 'desc' } }),
    prisma.customer.count({ where: { sourceSystem: { in: ['website', 'both'] } } }),
    prisma.customer.count({ where: { totalOrders: { gte: 1 } } }),
    prisma.campaignOrder.count(),
    prisma.campaignOrder.aggregate({ _sum: { revenue: true } }),
  ]);

  return ok({
    whatsapp,
    bot: { enabled: settings.botEnabled, autoReply: settings.autoReplyEnabled, aiEnabled: settings.aiEnabled },
    stats: {
      activeConversations, pendingConversations, humanConversations,
      newCustomersToday, totalCustomers, messagesToday, ordersToday,
      revenueToday: Number(revenueToday._sum.total ?? 0),
      optedOut, products, campaignsActive,
      // Website-connected marketing figures (spec §26).
      websiteCustomers, previousCustomers, campaignOrders,
      campaignRevenue: Number(campaignRevenueAgg._sum.revenue ?? 0),
    },
    queue,
    lastSync,
    recentConversations: recent,
  });
});
