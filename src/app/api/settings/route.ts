import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { getSettings, updateSettings } from '@/lib/bot/settings';
import { audit } from '@/lib/logger';
import { env } from '@/lib/env';
import { aiConfigured, activeAiModel } from '@/lib/bot/ai';
export const runtime = 'nodejs';

export const GET = handler(async () => {
  const settings = await getSettings(true);
  // Provider/model come from server env, never from the browser. The key itself
  // is never returned — only whether one is present.
  return ok({
    ...settings,
    ai: {
      provider: env().AI_PROVIDER,
      model: activeAiModel(),
      keyPresent: aiConfigured(),
    },
  });
});

const schema = z.object({
  botEnabled: z.boolean().optional(),
  autoReplyEnabled: z.boolean().optional(),
  aiEnabled: z.boolean().optional(),
  aiReplyEnabled: z.boolean().optional(),
  messageDelayMs: z.number().int().min(0).max(10000).optional(),
  businessHoursEnabled: z.boolean().optional(),
  businessHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  businessHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  timezone: z.string().optional(),
  awayMessage: z.string().max(1000).optional(),
  deliveryInsideDhaka: z.number().min(0).max(10000).optional(),
  deliveryOutsideDhaka: z.number().min(0).max(10000).optional(),
  freeDeliveryOver: z.number().min(0).max(1000000).optional(),
  paymentMethods: z.string().max(300).optional(),
  returnPolicy: z.string().max(300).optional(),
  storeUrl: z.string().url().optional(),
  maxOutboundPerMinute: z.number().int().min(1).max(60).optional(),
});
export const PATCH = handler(async ({ body, user, ip }) => {
  const updated = await updateSettings(body);
  await audit({ userId: user.id, action: 'settings.update', entity: 'BotSetting', meta: Object.keys(body).reduce((a, k) => ({ ...a, [k]: true }), {}), ip });
  return ok(updated);
}, { schema, roles: ['OWNER', 'ADMIN'] });
