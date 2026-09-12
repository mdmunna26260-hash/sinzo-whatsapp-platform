import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { renderTemplate, productVars, extractVariables, SUPPORTED_VARIABLES } from '@/lib/marketing/campaigns';
import { countAudience, type AudienceFilter } from '@/lib/marketing/segments';
import { prisma } from '@/lib/prisma';
export const runtime = 'nodejs';
const schema = z.object({
  bodyText: z.string().default(''),
  productId: z.string().optional().nullable(),
  linkUrl: z.string().optional().nullable(),
  mediaAssetId: z.string().optional().nullable(),
  audienceFilter: z.record(z.any()).default({ type: 'all' }),
  excludeOptedOut: z.boolean().default(true),
});
/** Live WhatsApp-style preview using a real contact name + real product data. */
export const POST = handler(async ({ body }) => {
  const vars = await productVars(body.productId ?? null);
  const sample = await prisma.customer.findFirst({ where: { name: { not: null } }, select: { name: true } });
  const rendered = renderTemplate(body.bodyText, { name: sample?.name ?? 'Rahim', ...vars });
  const withLink = body.linkUrl && !rendered.includes(body.linkUrl) ? `${rendered}\n\n${body.linkUrl}` : rendered;
  const counts = await countAudience(body.audienceFilter as AudienceFilter, body.excludeOptedOut);
  const media = body.mediaAssetId ? await prisma.mediaAsset.findUnique({ where: { id: body.mediaAssetId } }) : null;
  const used = extractVariables(body.bodyText);
  return ok({
    preview: withLink,
    media,
    audience: counts,
    variables: { used, supported: SUPPORTED_VARIABLES, unknown: used.filter((v) => !SUPPORTED_VARIABLES.includes(v as never)) },
  });
}, { schema, roles: ['OWNER', 'ADMIN'] });
