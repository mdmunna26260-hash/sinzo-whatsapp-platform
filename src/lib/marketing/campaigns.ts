import { CampaignStatus, type Campaign } from '@prisma/client';
import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { idempotencyKey } from '../crypto';
import { getAvailability, sortSizes } from '../products/service';
import { enqueueOutbound } from './queue';
import { buildAudienceWhere, countAudience, type AudienceFilter } from './segments';
import { campaignTransportWarning } from './campaign-policy';
import { compileAudience, type RuleNode } from './rules';
import { previewAudience } from './audience';
import { createTrackedLink, campaignRevenue } from './attribution';
import { isSendable } from '../whatsapp/eligibility';

/** Dates shown to customers are always Asia/Dhaka local. */
function formatDhakaDate(d: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

const log = scoped('campaigns');

/* ── Personalization ─────────────────────────────────────── */

export interface RenderVars {
  name?: string | null;
  product_name?: string | null;
  price?: string | null;
  discount?: string | null;
  product_url?: string | null;
  size?: string | null;
  color?: string | null;
  discount_price?: string | null;
  last_order_product?: string | null;
  last_order_date?: string | null;
  last_order_size?: string | null;
  last_order_color?: string | null;
  [k: string]: string | null | undefined;
}

export const SUPPORTED_VARIABLES = ['name', 'product_name', 'price', 'discount', 'product_url', 'size', 'color'] as const;

const FALLBACKS: Record<string, string> = {
  name: 'ভাই/আপু',
  product_name: 'our new collection',
  price: '',
  discount: '',
  product_url: '',
  size: '',
  color: '',
  discount_price: '',
  // Deliberately neutral: never imply a purchase we cannot prove (spec §10).
  last_order_product: 'your last order',
  last_order_date: '',
  last_order_size: '',
  last_order_color: '',
};

/**
 * Replace {{var}} tokens safely. A missing value never renders "undefined";
 * it falls back to a neutral phrase, and empty-value lines are cleaned up.
 */
export function renderTemplate(body: string, vars: RenderVars): string {
  let out = body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const v = vars[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
    return FALLBACKS[key] ?? '';
  });
  // Remove lines left empty by blank variables, and collapse blank runs.
  out = out
    .split('\n')
    .filter((line, i, arr) => !(line.trim() === '' && arr[i - 1]?.trim() === ''))
    .join('\n');
  return out.trim();
}

export function extractVariables(body: string): string[] {
  return [...new Set([...body.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]))];
}

const bdt = (n: number | string) => `৳${Number(n).toLocaleString('en-BD', { maximumFractionDigits: 0 })}`;

/** Product facts for personalization come from the synced catalog, never invented. */
export async function productVars(productId: string | null): Promise<RenderVars> {
  if (!productId) return {};
  const p = await prisma.product.findUnique({ where: { id: productId }, include: { variants: true, images: { orderBy: { position: 'asc' } } } });
  if (!p) return {};
  const av = getAvailability(p);
  const price = Number(p.price);
  const compare = p.comparePrice ? Number(p.comparePrice) : null;
  return {
    product_name: p.name.trim(),
    price: bdt(price),
    discount: compare && compare > price ? `${Math.round(((compare - price) / compare) * 100)}%` : '',
    product_url: p.url,
    size: sortSizes(av.availableSizes).join(' / '),
    color: av.availableColors.join(' / '),
  };
}

/* ── Safety check ────────────────────────────────────────── */

export interface SafetyCheck {
  audience: number;
  excludedOptedOut: number;
  excludedNoConsent: number;
  excludedNotOnWhatsApp: number;
  excludedRecentlyMessaged: number;
  finalRecipients: number;
  mediaCount: number;
  scheduledAt: Date | null;
  timezone: string;
  warnings: string[];
  canLaunch: boolean;
}

/** Pre-launch review shown to the admin before any message is queued. */
export async function campaignSafetyCheck(campaignId: string): Promise<SafetyCheck> {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { media: true, product: true, account: { select: { provider: true } } } });
  const filter = (campaign.audienceFilter ?? {}) as AudienceFilter;
  const campaignRules = (campaign.audienceRules ?? null) as RuleNode | null;

  // Use the same where-clause the send will use, so the numbers shown to the
  // admin match what is actually enqueued.
  const baseAudienceWhere = campaignRules
    ? compileAudience(campaignRules, { excludeOptedOut: campaign.excludeOptedOut })
    : buildAudienceWhere(filter, campaign.excludeOptedOut);
  const consentRequired = campaign.type === 'MARKETING';
  const audienceWhere = consentRequired
    ? { AND: [baseAudienceWhere, { marketingConsent: true }] }
    : baseAudienceWhere;

  let counts = campaignRules
    ? await (async () => {
        const p = await previewAudience(campaignRules, 0);
        return { included: p.eligible, excluded: p.excluded.total };
      })()
    : await countAudience(filter, campaign.excludeOptedOut);

  const excludedNoConsent = consentRequired
    ? await prisma.customer.count({ where: { AND: [baseAudienceWhere, { marketingConsent: false }] } })
    : 0;
  if (consentRequired) {
    counts = { ...counts, included: Math.max(0, counts.included - excludedNoConsent) };
  }

  // Numbers the provider confirmed are not reachable on WhatsApp.
  const excludedNotOnWhatsApp = await prisma.customer.count({
    where: {
      AND: [
        campaignRules
          ? compileAudience(campaignRules, { excludeOptedOut: campaign.excludeOptedOut, excludeNotOnWhatsApp: false })
          : buildAudienceWhere(filter, campaign.excludeOptedOut),
        { waEligibility: { in: ['NOT_ON_WHATSAPP', 'INVALID'] } },
      ],
    },
  });

  // Frequency guard: don't re-hit anyone messaged by a campaign very recently.
  let excludedRecentlyMessaged = 0;
  if (campaign.type === 'MARKETING' && campaign.minGapHours > 0) {
    const cutoff = new Date(Date.now() - campaign.minGapHours * 3600_000);
    excludedRecentlyMessaged = await prisma.customer.count({
      where: {
        AND: [
          audienceWhere,
          { campaignMsgs: { some: { sentAt: { gte: cutoff }, campaign: { type: 'MARKETING' } } } },
        ],
      },
    });
  }

  const warnings: string[] = [];
  const transportWarning = campaignTransportWarning(campaign.type, campaign.account.provider);
  if (transportWarning) warnings.push(transportWarning);
  if (!campaign.bodyText.trim()) warnings.push('Campaign message is empty.');
  if (counts.included === 0) warnings.push('No recipients match this audience.');
  if (!campaign.excludeOptedOut) warnings.push('Opted-out contacts are NOT excluded — this is not recommended and may violate policy.');
  if (campaign.type === 'MARKETING' && counts.included > 1000) warnings.push('Large marketing audience: sending will be throttled and may take a while.');
  const vars = extractVariables(campaign.bodyText);
  const unknown = vars.filter((v) => !SUPPORTED_VARIABLES.includes(v as never));
  if (unknown.length) warnings.push(`Unknown variables will use a safe fallback: ${unknown.join(', ')}`);
  if (excludedNotOnWhatsApp > 0) warnings.push(`${excludedNotOnWhatsApp} contact(s) are not on WhatsApp and will be skipped.`);
  if (vars.some((v) => ['product_name', 'price', 'product_url', 'size', 'color', 'discount'].includes(v)) && !campaign.productId) {
    warnings.push('Message uses product variables but no product is linked.');
  }

  const finalRecipients = Math.max(0, counts.included - excludedRecentlyMessaged);

  return {
    audience: counts.included + counts.excluded,
    excludedOptedOut: counts.excluded,
    excludedNoConsent,
    excludedNotOnWhatsApp,
    excludedRecentlyMessaged,
    finalRecipients,
    mediaCount: campaign.mediaAssetId ? 1 : 0,
    scheduledAt: campaign.scheduledAt,
    timezone: campaign.timezone,
    warnings,
    canLaunch: finalRecipients > 0 && !!campaign.bodyText.trim() && !transportWarning,
  };
}

/* ── Materialize + launch ────────────────────────────────── */

/**
 * Build the per-recipient CampaignMessage rows and push them to the outbound
 * queue. Bulk sending is never done inline from a web request.
 */
export async function materializeCampaign(campaignId: string): Promise<{ queued: number; skipped: number }> {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { media: true, account: { select: { provider: true } } } });
  const transportWarning = campaignTransportWarning(campaign.type, campaign.account.provider);
  if (transportWarning) throw new Error(transportWarning);

  // Prefer the website-connected rule tree; fall back to the legacy flat filter
  // so campaigns created before this upgrade keep working unchanged.
  const rules = (campaign.audienceRules ?? null) as RuleNode | null;
  const baseWhere = rules
    ? compileAudience(rules, { excludeOptedOut: campaign.excludeOptedOut })
    : buildAudienceWhere((campaign.audienceFilter ?? {}) as AudienceFilter, campaign.excludeOptedOut);
  // Marketing broadcasts require explicit recorded consent, regardless of the
  // audience definition or the opted-out exclusion toggle.
  const where = campaign.type === 'MARKETING'
    ? { AND: [baseWhere, { marketingConsent: true }, { optedOut: false }] }
    : baseWhere;

  const recipients = await prisma.customer.findMany({
    where,
    select: { id: true, phone: true, name: true, optedOut: true, marketingConsent: true, waEligibility: true },
  });

  const pVars = await productVars(campaign.productId);
  const cutoff = campaign.type === 'MARKETING' && campaign.minGapHours > 0 ? new Date(Date.now() - campaign.minGapHours * 3600_000) : null;

  let queued = 0;
  let skipped = 0;
  const throttle = Math.max(1, campaign.throttlePerMinute);
  const startAt = campaign.scheduledAt && campaign.scheduledAt > new Date() ? campaign.scheduledAt : new Date();

  for (const [i, c] of recipients.entries()) {
    // Final guards at send time — status may have changed since planning.
    if ((campaign.excludeOptedOut && c.optedOut) || (campaign.type === 'MARKETING' && (!c.marketingConsent || c.optedOut))) {
      skipped++;
      continue;
    }
    // Never enqueue a number the provider told us is not on WhatsApp.
    if (!isSendable(c)) {
      skipped++;
      continue;
    }
    if (cutoff) {
      const recent = await prisma.campaignMessage.findFirst({
        where: { customerId: c.id, sentAt: { gte: cutoff }, campaign: { type: 'MARKETING' } },
        select: { id: true },
      });
      if (recent) {
        skipped++;
        continue;
      }
    }

    // Per-customer variables come from real purchase history; missing values
    // fall back rather than rendering "undefined" (spec §9).
    const lastPurchase = await prisma.purchaseFact.findFirst({
      where: { customerId: c.id, completed: true },
      orderBy: { orderedAt: 'desc' },
      select: { productTitle: true, orderedAt: true, size: true, color: true },
    });

    const rendered = renderTemplate(campaign.bodyText, {
      name: c.name,
      ...pVars,
      last_order_product: lastPurchase?.productTitle ?? null,
      last_order_date: lastPurchase ? formatDhakaDate(lastPurchase.orderedAt) : null,
      last_order_size: lastPurchase?.size || null,
      last_order_color: lastPurchase?.color || null,
    });

    // Rewrite the campaign link as a tracked redirect so the resulting website
    // order can be attributed back to this campaign (spec §21).
    let link = campaign.linkUrl;
    if (link && campaign.trackLinks) {
      try {
        link = await createTrackedLink(campaignId, c.id, link);
      } catch (e) {
        await logError('campaigns.trackLink', e, { campaignId, customerId: c.id });
      }
    }
    const bodyWithLink = link && !rendered.includes(link) ? `${rendered}\n\n${link}` : rendered;
    const scheduledAt = new Date(startAt.getTime() + Math.floor(i / throttle) * 60_000);

    try {
      const cm = await prisma.campaignMessage.upsert({
        where: { campaignId_customerId: { campaignId, customerId: c.id } },
        create: { campaignId, customerId: c.id, phone: c.phone, renderedBody: bodyWithLink, mediaUrl: campaign.media?.url ?? null, scheduledAt, status: 'QUEUED' },
        update: { renderedBody: bodyWithLink, mediaUrl: campaign.media?.url ?? null, scheduledAt },
      });

      const mediaType = campaign.media?.type;
      await enqueueOutbound({
        accountId: campaign.accountId,
        customerId: c.id,
        campaignId,
        campaignMessageId: cm.id,
        phone: c.phone,
        category: campaign.type === 'TRANSACTIONAL' ? 'TRANSACTIONAL' : 'MARKETING',
        kind: mediaType === 'video' ? 'VIDEO' : mediaType === 'image' ? 'IMAGE' : mediaType === 'document' ? 'DOCUMENT' : 'TEXT',
        body: bodyWithLink,
        mediaUrl: campaign.media?.url ?? null,
        caption: campaign.media ? bodyWithLink : null,
        scheduledAt,
        idempotencyKey: idempotencyKey('campaign', campaignId, c.id),
      });
      queued++;
    } catch (e) {
      skipped++;
      await logError('campaigns.materialize', e, { campaignId, customerId: c.id });
    }
  }

  await prisma.campaignAnalytics.upsert({
    where: { campaignId },
    create: { campaignId, audience: recipients.length, queued },
    update: { audience: recipients.length, queued },
  });
  await prisma.campaign.update({
    where: { id: campaignId },
    data: { audienceCount: recipients.length, excludedCount: skipped, startedAt: new Date(), status: CampaignStatus.RUNNING },
  });

  log.info({ campaignId, queued, skipped }, 'campaign materialized');
  return { queued, skipped };
}

export async function launchCampaign(campaignId: string) {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, include: { account: { select: { provider: true } } } });
  if (!['DRAFT', 'SCHEDULED', 'PAUSED'].includes(campaign.status)) throw new Error(`Cannot launch a campaign in ${campaign.status} state`);
  const transportWarning = campaignTransportWarning(campaign.type, campaign.account.provider);
  if (transportWarning) throw new Error(transportWarning);

  if (campaign.scheduledAt && campaign.scheduledAt > new Date()) {
    await prisma.campaign.update({ where: { id: campaignId }, data: { status: CampaignStatus.SCHEDULED } });
    return { scheduled: true, queued: 0 };
  }
  const res = await materializeCampaign(campaignId);
  return { scheduled: false, ...res };
}

export async function pauseCampaign(campaignId: string) {
  // Jobs are held, not destroyed, so resuming restores the exact same queue.
  await prisma.outboundJob.updateMany({
    where: { campaignId, status: 'QUEUED' },
    data: { status: 'SKIPPED', lastError: 'Campaign paused' },
  });
  return prisma.campaign.update({ where: { id: campaignId }, data: { status: CampaignStatus.PAUSED } });
}

export async function resumeCampaign(campaignId: string) {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  if (campaign.status !== 'PAUSED') throw new Error('Only a paused campaign can be resumed');

  const throttle = Math.max(1, campaign.throttlePerMinute);
  const now = Date.now();

  // 1. Un-hold the jobs paused earlier, re-spreading them over the throttle window.
  const held = await prisma.outboundJob.findMany({
    where: { campaignId, status: 'SKIPPED', lastError: 'Campaign paused' },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const [i, job] of held.entries()) {
    await prisma.outboundJob.update({
      where: { id: job.id },
      data: {
        status: 'QUEUED',
        lastError: null,
        lockedAt: null,
        lockedBy: null,
        scheduledAt: new Date(now + Math.floor(i / throttle) * 60_000),
      },
    });
  }

  // 2. Any recipient that never got a job (e.g. paused mid-materialization) gets one.
  const orphans = await prisma.campaignMessage.findMany({
    where: { campaignId, status: 'QUEUED', job: { is: null } },
    select: { id: true, customerId: true, phone: true, renderedBody: true, mediaUrl: true },
  });
  for (const [i, cm] of orphans.entries()) {
    await enqueueOutbound({
      accountId: campaign.accountId,
      customerId: cm.customerId,
      campaignId,
      campaignMessageId: cm.id,
      phone: cm.phone,
      category: campaign.type === 'TRANSACTIONAL' ? 'TRANSACTIONAL' : 'MARKETING',
      kind: cm.mediaUrl ? 'IMAGE' : 'TEXT',
      body: cm.renderedBody,
      mediaUrl: cm.mediaUrl,
      caption: cm.mediaUrl ? cm.renderedBody : null,
      scheduledAt: new Date(now + Math.floor((held.length + i) / throttle) * 60_000),
      idempotencyKey: idempotencyKey('campaign', campaignId, cm.id),
    });
  }

  log.info({ campaignId, resumed: held.length, added: orphans.length }, 'campaign resumed');
  return prisma.campaign.update({ where: { id: campaignId }, data: { status: CampaignStatus.RUNNING } });
}

export async function cancelCampaign(campaignId: string) {
  await prisma.outboundJob.updateMany({ where: { campaignId, status: { in: ['QUEUED', 'PROCESSING', 'SKIPPED'] } }, data: { status: 'CANCELLED', lastError: 'Campaign cancelled' } });
  await prisma.campaignMessage.updateMany({ where: { campaignId, status: 'QUEUED' }, data: { status: 'SKIPPED', error: 'Campaign cancelled' } });
  return prisma.campaign.update({ where: { id: campaignId }, data: { status: CampaignStatus.CANCELLED, completedAt: new Date() } });
}

/** Scheduler tick: start campaigns whose time has come, incl. recurrence. */
export async function runDueCampaigns() {
  const due = await prisma.campaign.findMany({
    where: { status: CampaignStatus.SCHEDULED, scheduledAt: { lte: new Date() } },
    select: { id: true, name: true },
  });
  for (const c of due) {
    try {
      await materializeCampaign(c.id);
      log.info({ campaignId: c.id, name: c.name }, 'scheduled campaign started');
    } catch (e) {
      await logError('campaigns.due', e, { campaignId: c.id });
      await prisma.campaign.update({ where: { id: c.id }, data: { status: CampaignStatus.FAILED, lastError: e instanceof Error ? e.message : String(e) } });
    }
  }
  await completeFinishedCampaigns();
}

async function completeFinishedCampaigns() {
  const running = await prisma.campaign.findMany({ where: { status: CampaignStatus.RUNNING }, select: { id: true, recurrence: true, recurrenceEndAt: true, scheduledAt: true } });
  for (const c of running) {
    const pending = await prisma.outboundJob.count({ where: { campaignId: c.id, status: { in: ['QUEUED', 'PROCESSING'] } } });
    if (pending > 0) continue;
    await prisma.campaign.update({ where: { id: c.id }, data: { status: CampaignStatus.COMPLETED, completedAt: new Date() } });
    await scheduleNextRecurrence(c.id);
  }
}

/** Recurring campaigns re-arm with the frequency guard intact. */
async function scheduleNextRecurrence(campaignId: string) {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  if (!c.recurrence || c.recurrence === 'NONE') return;
  const base = c.scheduledAt ?? new Date();
  const next = new Date(base);
  if (c.recurrence === 'DAILY') next.setDate(next.getDate() + 1);
  else if (c.recurrence === 'WEEKLY') next.setDate(next.getDate() + 7);
  else if (c.recurrence === 'MONTHLY') next.setMonth(next.getMonth() + 1);
  else return;
  if (c.recurrenceEndAt && next > c.recurrenceEndAt) return;

  await prisma.campaign.create({
    data: {
      name: `${c.name} (${next.toISOString().slice(0, 10)})`,
      type: c.type,
      status: CampaignStatus.SCHEDULED,
      accountId: c.accountId,
      createdById: c.createdById,
      productId: c.productId,
      templateId: c.templateId,
      bodyText: c.bodyText,
      mediaAssetId: c.mediaAssetId,
      linkUrl: c.linkUrl,
      audienceFilter: c.audienceFilter as object,
      excludeOptedOut: c.excludeOptedOut,
      scheduledAt: next,
      timezone: c.timezone,
      recurrence: c.recurrence,
      recurrenceEndAt: c.recurrenceEndAt,
      // Safeguard: recurring runs never message the same person too often.
      minGapHours: Math.max(c.minGapHours, 24),
      throttlePerMinute: c.throttlePerMinute,
    },
  });
  log.info({ campaignId, next }, 'next recurrence scheduled');
}

/** Recompute analytics from the message rows (authoritative). */
export async function refreshCampaignAnalytics(campaignId?: string) {
  const ids = campaignId
    ? [campaignId]
    : (await prisma.campaign.findMany({ where: { status: { in: ['RUNNING', 'COMPLETED'] } }, select: { id: true }, take: 50 })).map((c) => c.id);

  for (const id of ids) {
    const grouped = await prisma.campaignMessage.groupBy({ by: ['status'], where: { campaignId: id }, _count: { _all: true } });
    const get = (s: string) => grouped.find((g) => g.status === s)?._count._all ?? 0;
    const sent = get('SENT') + get('DELIVERED') + get('READ') + get('REPLIED');
    const delivered = get('DELIVERED') + get('READ') + get('REPLIED');
    const read = get('READ') + get('REPLIED');
    const audience = grouped.reduce((s, g) => s + g._count._all, 0);
    const optedOut = await prisma.campaignMessage.count({ where: { campaignId: id, customer: { optedOut: true } } });

    // Clicks and attributed revenue (spec §20/§21).
    const clickAgg = await prisma.campaignClick.aggregate({ where: { campaignId: id }, _sum: { clicks: true } });
    const { orders, revenue } = await campaignRevenue(id);

    const stats = {
      audience, queued: get('QUEUED'), sent, delivered, read,
      replied: get('REPLIED'), failed: get('FAILED'), optedOut,
      clicks: clickAgg._sum.clicks ?? 0, orders, revenue,
    };
    await prisma.campaignAnalytics.upsert({
      where: { campaignId: id },
      create: { campaignId: id, ...stats },
      update: stats,
    });
  }
}

/** Provider delivery receipts -> campaign analytics. */
export async function applyDeliveryStatus(providerMessageId: string, status: 'sent' | 'delivered' | 'read' | 'failed', at: Date) {
  const msg = await prisma.message.findFirst({ where: { waMessageId: providerMessageId }, select: { id: true, campaignId: true, customerId: true } });
  if (msg) {
    await prisma.message.update({
      where: { id: msg.id },
      data: {
        status: status === 'failed' ? 'FAILED' : status === 'read' ? 'READ' : status === 'delivered' ? 'DELIVERED' : 'SENT',
        ...(status === 'delivered' ? { deliveredAt: at } : {}),
        ...(status === 'read' ? { readAt: at } : {}),
      },
    });
  }

  const job = await prisma.outboundJob.findFirst({ where: { campaignId: { not: null }, customerId: msg?.customerId ?? undefined, status: 'SENT' }, orderBy: { sentAt: 'desc' }, select: { campaignMessageId: true } });
  const cmId = job?.campaignMessageId;
  if (!cmId) return;

  const cm = await prisma.campaignMessage.findUnique({ where: { id: cmId }, select: { status: true, campaignId: true } });
  if (!cm) return;
  const rank = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3, REPLIED: 4, FAILED: 5, SKIPPED: 6 } as const;
  const nextStatus = status === 'failed' ? 'FAILED' : status === 'read' ? 'READ' : status === 'delivered' ? 'DELIVERED' : 'SENT';
  if (cm.status !== 'REPLIED' && rank[nextStatus] > rank[cm.status]) {
    await prisma.campaignMessage.update({
      where: { id: cmId },
      data: { status: nextStatus, ...(status === 'delivered' ? { deliveredAt: at } : {}), ...(status === 'read' ? { readAt: at } : {}) },
    });
    await prisma.messageDeliveryEvent.create({ data: { campaignMessageId: cmId, event: status, occurredAt: at } });
  }
}

export type CampaignWithCounts = Campaign & { analytics: { sent: number; delivered: number; read: number; replied: number; failed: number } | null };
