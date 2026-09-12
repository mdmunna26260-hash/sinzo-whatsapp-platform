import { ConversationMode, ConversationStatus, type Customer, type Conversation } from '@prisma/client';
import { prisma } from '../prisma';
import { scoped } from '../logger';
import { toJid } from '../phone';

const log = scoped('conversation');

export const SYSTEM_TAGS = {
  NEW: 'New Customer',
  INTERESTED: 'Interested',
  ORDERED: 'Ordered',
  REPEAT: 'Repeat Customer',
  VIP: 'VIP',
  HUMAN: 'Human Support',
  ABANDONED: 'Abandoned',
  OPTED_OUT: 'Opted Out',
} as const;

export async function ensureSystemTags() {
  for (const name of Object.values(SYSTEM_TAGS)) {
    await prisma.customerTag.upsert({ where: { name }, create: { name, isSystem: true }, update: {} });
  }
}

export async function addTag(customerId: string, name: string) {
  const tag = await prisma.customerTag.upsert({ where: { name }, create: { name, isSystem: false }, update: {} });
  await prisma.customerTagLink.upsert({
    where: { customerId_tagId: { customerId, tagId: tag.id } },
    create: { customerId, tagId: tag.id },
    update: {},
  });
}

export async function removeTag(customerId: string, name: string) {
  const tag = await prisma.customerTag.findUnique({ where: { name } });
  if (tag) await prisma.customerTagLink.deleteMany({ where: { customerId, tagId: tag.id } });
}

/** Upsert the customer profile from any inbound touchpoint. */
export async function getOrCreateCustomer(phone: string, pushName?: string | null): Promise<Customer & { isNew: boolean }> {
  const existing = await prisma.customer.findUnique({ where: { phone } });
  if (existing) {
    const updated = await prisma.customer.update({
      where: { id: existing.id },
      data: {
        lastContactAt: new Date(),
        // Never overwrite an admin-entered name with a WhatsApp push name.
        ...(pushName && !existing.name ? { name: pushName, pushName } : pushName ? { pushName } : {}),
        ...(existing.waJid ? {} : { waJid: toJid(phone) }),
      },
    });
    return { ...updated, isNew: false };
  }

  const created = await prisma.customer.create({
    data: {
      phone,
      waJid: toJid(phone),
      name: pushName ?? null,
      pushName: pushName ?? null,
      source: 'whatsapp',
      firstContactAt: new Date(),
      lastContactAt: new Date(),
    },
  });
  await addTag(created.id, SYSTEM_TAGS.NEW);
  log.info({ customerId: created.id }, 'customer created');
  return { ...created, isNew: true };
}

export async function getOrCreateConversation(customerId: string, accountId: string): Promise<Conversation> {
  const existing = await prisma.conversation.findUnique({ where: { customerId_accountId: { customerId, accountId } } });
  if (existing) return existing;
  return prisma.conversation.create({ data: { customerId, accountId, mode: 'BOT', status: 'OPEN' } });
}

/** Recent turns for context-aware replies (bounded — never loads full history). */
export async function getRecentMessages(conversationId: string, take = 12) {
  const rows = await prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    take,
    select: { direction: true, body: true, intent: true, createdAt: true, isBot: true },
  });
  return rows.reverse();
}

export async function setContextProduct(conversationId: string, productId: string, extra: { size?: string | null; color?: string | null } = {}) {
  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      contextProductId: productId,
      ...(extra.size !== undefined ? { contextSize: extra.size } : {}),
      ...(extra.color !== undefined ? { contextColor: extra.color } : {}),
    },
  });
}

export async function recordInterest(customerId: string, productId: string, size?: string | null, color?: string | null) {
  await prisma.customerInterest.upsert({
    where: { customerId_productId: { customerId, productId } },
    create: { customerId, productId, size: size ?? null, color: color ?? null },
    update: { hits: { increment: 1 }, lastSeenAt: new Date(), ...(size ? { size } : {}), ...(color ? { color } : {}) },
  });
  await addTag(customerId, SYSTEM_TAGS.INTERESTED);
}

export async function requestHumanHandover(conversationId: string, reason: string) {
  const conv = await prisma.conversation.update({
    where: { id: conversationId },
    data: { mode: ConversationMode.HUMAN, status: ConversationStatus.HUMAN_REQUIRED, handoverReason: reason, handoverAt: new Date() },
    include: { customer: true },
  });
  await addTag(conv.customerId, SYSTEM_TAGS.HUMAN);
  log.info({ conversationId, reason }, 'handover to human');
  return conv;
}

export async function setConversationMode(conversationId: string, mode: ConversationMode, assignedToId?: string | null) {
  const conv = await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      mode,
      status: mode === ConversationMode.BOT ? ConversationStatus.OPEN : ConversationStatus.HUMAN_REQUIRED,
      assignedToId: assignedToId ?? null,
      ...(mode === ConversationMode.BOT ? { handoverReason: null, handoverAt: null } : {}),
    },
  });
  if (mode === ConversationMode.BOT) await removeTag(conv.customerId, SYSTEM_TAGS.HUMAN);
  return conv;
}

export async function markConversationRead(conversationId: string) {
  await prisma.conversation.update({ where: { id: conversationId }, data: { unreadCount: 0 } });
}

/** Mark a customer opted out of marketing. Transactional messaging is unaffected. */
export async function optOutCustomer(customerId: string, opts: { keyword?: string; source?: string; reason?: string } = {}) {
  const customer = await prisma.customer.update({
    where: { id: customerId },
    data: { optedOut: true, optedOutAt: new Date(), marketingConsent: false },
  });
  await prisma.optOut.create({
    data: { customerId, phone: customer.phone, keyword: opts.keyword ?? null, source: opts.source ?? 'customer', reason: opts.reason ?? null },
  });
  await addTag(customerId, SYSTEM_TAGS.OPTED_OUT);
  // Cancel any queued marketing already scheduled for this customer.
  await prisma.outboundJob.updateMany({
    where: { customerId, status: 'QUEUED', category: 'MARKETING' },
    data: { status: 'CANCELLED', lastError: 'Customer opted out' },
  });
  await prisma.campaignMessage.updateMany({
    where: { customerId, status: 'QUEUED' },
    data: { status: 'SKIPPED', error: 'Customer opted out' },
  });
  log.info({ customerId }, 'customer opted out of marketing');
  return customer;
}

export async function optInCustomer(customerId: string, source: string) {
  await removeTag(customerId, SYSTEM_TAGS.OPTED_OUT);
  return prisma.customer.update({
    where: { id: customerId },
    data: { optedOut: false, optedOutAt: null, marketingConsent: true, consentSource: source },
  });
}
