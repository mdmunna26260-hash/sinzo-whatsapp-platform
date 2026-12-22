import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { handler, ok, fail, parsePaging } from '@/lib/server/api';
import { getDefaultAccount } from '@/lib/whatsapp/manager';
import { countAudience, type AudienceFilter } from '@/lib/marketing/segments';
import { previewAudience } from '@/lib/marketing/audience';
import type { RuleNode } from '@/lib/marketing/rules';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(async ({ req }) => {
  const { page, pageSize, skip, take, q } = parsePaging(req);
  const status = new URL(req.url).searchParams.get('status');
  const where = { ...(status && status !== 'ALL' ? { status: status as never } : {}), ...(q ? { name: { contains: q, mode: 'insensitive' as const } } : {}) };
  const [items, total] = await Promise.all([
    prisma.campaign.findMany({ where, skip, take, orderBy: { createdAt: 'desc' }, include: { analytics: true, media: true, product: { select: { name: true } }, createdBy: { select: { name: true } } } }),
    prisma.campaign.count({ where }),
  ]);
  return ok({ items, total, page, pageSize, pages: Math.ceil(total / pageSize) });
});

const schema = z.object({
  name: z.string().min(2).max(120),
  accountId: z.string().optional(),
  type: z.enum(['MARKETING', 'TRANSACTIONAL']).default('MARKETING'),
  bodyText: z.string().min(1).max(4000),
  productId: z.string().optional().nullable(),
  mediaAssetId: z.string().optional().nullable(),
  templateId: z.string().optional().nullable(),
  linkUrl: z.string().url().optional().or(z.literal('')).nullable(),
  audienceFilter: z.record(z.any()).default({ type: 'all' }),
  // Website-connected rule tree (spec §4). Supersedes audienceFilter when set.
  audienceRules: z.any().optional().nullable(),
  savedAudienceId: z.string().optional().nullable(),
  trackLinks: z.boolean().default(true),
  excludeOptedOut: z.boolean().default(true),
  scheduledAt: z.string().datetime().optional().nullable(),
  timezone: z.string().default('Asia/Dhaka'),
  recurrence: z.enum(['NONE', 'DAILY', 'WEEKLY', 'MONTHLY']).default('NONE'),
  recurrenceEndAt: z.string().datetime().optional().nullable(),
  minGapHours: z.number().int().min(0).max(720).default(48),
  throttlePerMinute: z.number().int().min(1).max(60).default(12),
});

export const POST = handler(async ({ body, user, ip }) => {
  const account = body.accountId
    ? await prisma.whatsAppAccount.findFirst({ where: { id: body.accountId, isActive: true } })
    : await getDefaultAccount();
  if (!account) return fail('WhatsApp account not found or inactive', 404);

  // Resolve the audience: an explicit rule tree wins, then a saved audience,
  // then the legacy flat filter.
  let rules = (body.audienceRules ?? null) as RuleNode | null;
  if (!rules && body.savedAudienceId) {
    const saved = await prisma.savedAudience.findUnique({ where: { id: body.savedAudienceId } });
    if (saved) rules = saved.rules as RuleNode | null;
  }

  const counts = rules
    ? await (async () => {
        const p = await previewAudience(rules, 0);
        return { included: p.eligible, excluded: p.excluded.total };
      })()
    : await countAudience(body.audienceFilter as AudienceFilter, body.excludeOptedOut);
  const campaign = await prisma.campaign.create({
    data: {
      name: body.name, type: body.type, bodyText: body.bodyText,
      accountId: account.id, createdById: user.id,
      productId: body.productId || null, mediaAssetId: body.mediaAssetId || null, templateId: body.templateId || null,
      linkUrl: body.linkUrl || null,
      audienceFilter: body.audienceFilter as object,
      audienceRules: (rules ?? undefined) as object | undefined,
      savedAudienceId: body.savedAudienceId || null,
      trackLinks: body.trackLinks,
      excludeOptedOut: body.excludeOptedOut,
      scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null,
      timezone: body.timezone,
      recurrence: body.recurrence,
      recurrenceEndAt: body.recurrenceEndAt ? new Date(body.recurrenceEndAt) : null,
      minGapHours: body.minGapHours,
      throttlePerMinute: body.throttlePerMinute,
      audienceCount: counts.included,
      excludedCount: counts.excluded,
      status: 'DRAFT',
    },
  });
  await audit({ userId: user.id, action: 'campaign.create', entity: 'Campaign', entityId: campaign.id, meta: { name: body.name }, ip });
  return ok(campaign);
}, { schema, roles: ['OWNER', 'ADMIN'] });
