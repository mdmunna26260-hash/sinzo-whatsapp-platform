import { prisma } from '@/lib/prisma';
import { handler, fail } from '@/lib/server/api';
import { campaignReportCsv, type CampaignReportRow } from '@/lib/marketing/report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Download recipient-level delivery history as spreadsheet-safe CSV. */
export const GET = handler(async ({ params }) => {
  const campaign = await prisma.campaign.findUnique({ where: { id: params.id }, select: { id: true, name: true } });
  if (!campaign) return fail('Campaign not found', 404);
  const messages = await prisma.campaignMessage.findMany({
    where: { campaignId: campaign.id },
    orderBy: { createdAt: 'asc' },
    take: 100_000,
    select: {
      phone: true, status: true, renderedBody: true, attempts: true, error: true,
      createdAt: true, sentAt: true, deliveredAt: true, readAt: true, repliedAt: true, failedAt: true,
      customer: { select: { name: true } },
    },
  });
  const rows: CampaignReportRow[] = messages.map((m: {
    phone: string; status: string; renderedBody: string; attempts: number; error: string | null;
    createdAt: Date; sentAt: Date | null; deliveredAt: Date | null; readAt: Date | null;
    repliedAt: Date | null; failedAt: Date | null; customer: { name: string | null };
  }) => ({ ...m, name: m.customer.name }));
  const csv = campaignReportCsv(rows);
  const filename = `sinzo-campaign-${campaign.id}-report.csv`;
  return new Response(`\uFEFF${csv}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}, { roles: ['OWNER', 'ADMIN'] });
