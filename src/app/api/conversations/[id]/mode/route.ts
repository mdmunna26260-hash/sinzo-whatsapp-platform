import { z } from 'zod';
import { handler, ok } from '@/lib/server/api';
import { setConversationMode } from '@/lib/bot/conversation-service';
import { audit } from '@/lib/logger';
export const runtime = 'nodejs';
const schema = z.object({ mode: z.enum(['BOT', 'HUMAN']) });
export const POST = handler(async ({ params, body, user, ip }) => {
  const conv = await setConversationMode(params.id, body.mode, body.mode === 'HUMAN' ? user.id : null);
  await audit({ userId: user.id, action: `conversation.mode.${body.mode.toLowerCase()}`, entity: 'Conversation', entityId: params.id, ip });
  return ok(conv);
}, { schema, roles: ['OWNER', 'ADMIN', 'AGENT'] });
