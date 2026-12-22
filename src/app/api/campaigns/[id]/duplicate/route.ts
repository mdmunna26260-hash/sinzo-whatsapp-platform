import { prisma } from '@/lib/prisma';
import { handler, fail, ok } from '@/lib/server/api';
import { audit } from '@/lib/logger';

export const runtime = 'nodejs';

/** Create a fresh draft from an existing campaign without copying delivery history. */
export const POST = handler(async ({ params, user, ip }) => {
  const source = await prisma.campaign.findUnique({ where: { id: params.id } });
  if (!source) return fail('Campaign not found', 404);
  const copy = await prisma.campaign.create({
    data: {
      name: `${source.name} (copy)`.slice(0, 120),
      type: source.type,
      status: 'DRAFT',
      accountId: source.accountId,
      createdById: user.id,
      productId: source.productId,
      templateId: source.templateId,
      bodyText: source.bodyText,
      mediaAssetId: source.mediaAssetId,
      linkUrl: source.linkUrl,
      audienceFilter: source.audienceFilter as object,
      audienceRules: source.audienceRules as object | undefined,
      savedAudienceId: source.savedAudienceId,
      trackLinks: source.trackLinks,
      excludeOptedOut: source.excludeOptedOut,
      timezone: source.timezone,
      recurrence: 'NONE',
      minGapHours: source.minGapHours,
      throttlePerMinute: source.throttlePerMinute,
      audienceCount: 0,
      excludedCount: 0,
    },
  });
  await audit({ userId: user.id, action: 'campaign.duplicate', entity: 'Campaign', entityId: copy.id, meta: { sourceId: source.id }, ip });
  return ok(copy, { status: 201 });
}, { roles: ['OWNER', 'ADMIN'], rateLimit: { limit: 20, windowMs: 60_000 } });
