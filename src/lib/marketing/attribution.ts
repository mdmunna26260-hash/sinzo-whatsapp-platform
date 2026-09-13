import { randomBytes } from 'node:crypto';
import { prisma } from '../prisma';
import { env } from '../env';
import { normalizePhone } from '../phone';
import { scoped, logError } from '../logger';
import { commerceConfigured, fetchRecentCommerceOrders, COMPLETED_ORDER_STATUSES } from '../commerce/gateway';

const log = scoped('attribution');

/**
 * Campaign → order attribution (spec §21).
 *
 * Tracked links use an opaque random token, so a public URL never contains a
 * phone number, customer id or any other personal data. The token resolves
 * server-side to the campaign + customer.
 */

/** Create (or reuse) a tracked link for one recipient of one campaign. */
export async function createTrackedLink(campaignId: string, customerId: string | null, targetUrl: string): Promise<string> {
  const existing = await prisma.campaignClick.findFirst({
    where: { campaignId, customerId, targetUrl },
    select: { token: true },
  });
  const token = existing?.token ?? randomBytes(9).toString('base64url');

  if (!existing) {
    await prisma.campaignClick.create({ data: { token, campaignId, customerId, targetUrl } });
  }
  const base = env().APP_URL.replace(/\/$/, '');
  return `${base}/r/${token}`;
}

/** Resolve a token to its destination and record the click. */
export async function resolveTrackedLink(token: string, userAgent?: string | null) {
  const row = await prisma.campaignClick.findUnique({ where: { token } });
  if (!row) return null;

  const now = new Date();
  await prisma.campaignClick.update({
    where: { token },
    data: {
      clicks: { increment: 1 },
      lastClickAt: now,
      ...(row.firstClickAt ? {} : { firstClickAt: now }),
      ...(userAgent ? { userAgent: userAgent.slice(0, 300) } : {}),
    },
  });

  // Append campaign UTM parameters without clobbering existing query strings.
  let url: URL;
  try {
    url = new URL(row.targetUrl);
  } catch {
    return { url: row.targetUrl, campaignId: row.campaignId };
  }
  url.searchParams.set('utm_source', 'whatsapp');
  url.searchParams.set('utm_medium', 'campaign');
  url.searchParams.set('utm_campaign', row.campaignId);
  // Opaque click token, used to match the resulting order back to this send.
  url.searchParams.set('sinzo_ref', token);

  return { url: url.toString(), campaignId: row.campaignId };
}

const isCompleted = (s: string) => (COMPLETED_ORDER_STATUSES as readonly string[]).includes((s ?? '').toUpperCase());

/**
 * Match recent website orders back to campaigns.
 *
 * Two strategies, both conservative:
 *   1. "link"  — the order's attribution blob carries our click token or
 *                utm_campaign. High confidence.
 *   2. "phone_window" — the customer clicked a campaign link and then ordered
 *                from the same phone number within `windowHours`. Medium
 *                confidence.
 *
 * Orders that cannot be tied to a campaign are simply left unattributed;
 * revenue is never guessed (spec §20).
 */
export async function reconcileCampaignOrders(windowHours = 72): Promise<{ scanned: number; attributed: number }> {
  if (!commerceConfigured()) return { scanned: 0, attributed: 0 };

  const since = new Date(Date.now() - windowHours * 3600_000);
  let orders: Awaited<ReturnType<typeof fetchRecentCommerceOrders>>;
  try {
    orders = await fetchRecentCommerceOrders(since);
  } catch (err) {
    await logError('attribution.fetchOrders', err);
    return { scanned: 0, attributed: 0 };
  }

  let attributed = 0;

  for (const order of orders) {
    if (!isCompleted(order.status)) continue;

    let campaignId: string | null = null;
    let customerId: string | null = null;
    let method: 'link' | 'phone_window' = 'link';
    let confidence: 'high' | 'medium' = 'high';

    // ── Strategy 1: token or utm_campaign inside the attribution blob.
    const blob = order.attribution ?? '';
    const tokenMatch = blob.match(/sinzo_ref=([A-Za-z0-9_-]{8,})/);
    const utmMatch = blob.match(/utm_campaign=([A-Za-z0-9_-]{10,})/);

    if (tokenMatch) {
      const click = await prisma.campaignClick.findUnique({ where: { token: tokenMatch[1] } });
      if (click) { campaignId = click.campaignId; customerId = click.customerId; }
    }
    if (!campaignId && utmMatch) {
      const exists = await prisma.campaign.findUnique({ where: { id: utmMatch[1] }, select: { id: true } });
      if (exists) campaignId = exists.id;
    }

    // ── Strategy 2: clicked then ordered from the same number.
    if (!campaignId) {
      const phone = normalizePhone(order.phone);
      if (!phone.ok) continue;
      const customer = await prisma.customer.findUnique({ where: { phone: phone.phone }, select: { id: true } });
      if (!customer) continue;

      const click = await prisma.campaignClick.findFirst({
        where: {
          customerId: customer.id,
          firstClickAt: { not: null, lte: order.createdAt, gte: new Date(order.createdAt.getTime() - windowHours * 3600_000) },
        },
        orderBy: { lastClickAt: 'desc' },
      });
      if (!click) continue;
      campaignId = click.campaignId;
      customerId = customer.id;
      method = 'phone_window';
      confidence = 'medium';
    }

    if (!campaignId) continue;

    await prisma.campaignOrder.upsert({
      where: { campaignId_externalOrderId: { campaignId, externalOrderId: String(order.id) } },
      create: {
        campaignId,
        customerId,
        externalOrderId: String(order.id),
        orderCode: order.code,
        revenue: Number(order.total ?? 0),
        orderedAt: order.createdAt,
        method,
        confidence,
      },
      update: { revenue: Number(order.total ?? 0), orderCode: order.code },
    });
    attributed++;
  }

  if (attributed) log.info({ scanned: orders.length, attributed }, 'campaign orders reconciled');
  return { scanned: orders.length, attributed };
}

/** Aggregate attributed orders + revenue for a campaign. */
export async function campaignRevenue(campaignId: string) {
  const rows = await prisma.campaignOrder.findMany({
    where: { campaignId },
    select: { revenue: true, confidence: true },
  });
  return {
    orders: rows.length,
    revenue: rows.reduce((sum, r) => sum + Number(r.revenue), 0),
    highConfidence: rows.filter((r) => r.confidence === 'high').length,
  };
}
