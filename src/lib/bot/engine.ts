import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { idempotencyKey } from '../crypto';
import type { InboundMessage } from '../whatsapp/types';
import { findBestProduct, getProductById, searchProducts } from '../products/service';
import { detectIntent, LOW_CONFIDENCE, type Intent, type IntentResult } from './intent';
import { aiConfigured, classifyWithAi, rewriteGroundedReply } from './ai';
import {
  addTag,
  getOrCreateConversation,
  getOrCreateCustomer,
  getRecentMessages,
  optOutCustomer,
  recordInterest,
  requestHumanHandover,
  setContextProduct,
  SYSTEM_TAGS,
} from './conversation-service';
import { getSettings, isWithinBusinessHours } from './settings';
import {
  formatColors,
  formatDelivery,
  formatOrderStatus,
  formatPayment,
  formatPrice,
  formatProductCard,
  formatProductList,
  formatSizeChart,
  formatSizeRecommendation,
  formatSizes,
  formatStockCheck,
  type BotReply,
} from './responder';
import { enqueueOutbound } from '../marketing/queue';

const log = scoped('bot-engine');

/**
 * Inbound pipeline:
 *  parse -> persist -> intent -> business services (source of truth) -> reply -> queue
 * Every step is defensive: one failed message never breaks the socket or the app.
 */
export async function handleInboundMessage(msg: InboundMessage): Promise<void> {
  try {
    // ── Idempotency: webhook retries / socket reconnects must not double-process.
    const existing = await prisma.message.findUnique({
      where: { accountId_waMessageId: { accountId: msg.accountId, waMessageId: msg.providerMessageId } },
      select: { id: true },
    });
    if (existing) {
      log.debug({ id: msg.providerMessageId }, 'duplicate inbound ignored');
      return;
    }

    const customer = await getOrCreateCustomer(msg.from, msg.pushName);
    const conversation = await getOrCreateConversation(customer.id, msg.accountId);

    const text = (msg.text ?? msg.caption ?? '').trim();

    const stored = await prisma.message.create({
      data: {
        waMessageId: msg.providerMessageId,
        conversationId: conversation.id,
        customerId: customer.id,
        accountId: msg.accountId,
        direction: 'INBOUND',
        kind: msg.kind,
        status: 'RECEIVED',
        body: text || null,
        mediaUrl: msg.mediaUrl ?? null,
        mediaMime: msg.mediaMime ?? null,
        caption: msg.caption ?? null,
        createdAt: msg.timestamp,
      },
    });

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: msg.timestamp,
        lastMessagePreview: (text || `[${msg.kind.toLowerCase()}]`).slice(0, 160),
        unreadCount: { increment: 1 },
      },
    });

    // ── A reply to a campaign closes the analytics loop.
    await markCampaignReply(customer.id);

    const settings = await getSettings();
    const detection = detectIntent(text);

    await prisma.message.update({
      where: { id: stored.id },
      data: { intent: detection.intent, intentScore: detection.score },
    });

    // Surfaced in the inbox list so agents see what the customer last asked about.
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { lastIntent: detection.intent },
    });

    // ── Opt-out is honoured regardless of bot mode or business hours.
    if (detection.intent === 'OPT_OUT') {
      await optOutCustomer(customer.id, { keyword: text.slice(0, 40), source: 'customer' });
      await queueReply(conversation.id, customer.id, msg.accountId, customer.phone, [
        { text: 'Apnake marketing message pathano bondho kore dilam. Order related update pathabo.\n\nAbar pete chaile "START" likhe pathaben.' },
      ], 'OPT_OUT');
      return;
    }

    if (/^\s*(start|subscribe|chai)\s*$/i.test(text) && customer.optedOut) {
      const { optInCustomer } = await import('./conversation-service');
      await optInCustomer(customer.id, 'whatsapp-keyword');
      await queueReply(conversation.id, customer.id, msg.accountId, customer.phone, [{ text: 'Dhonnobad! Apni abar amader update pete thakben.' }], 'THANKS');
      return;
    }

    // ── Human mode: log only, let the agent reply from the dashboard.
    if (conversation.mode === 'HUMAN') {
      log.info({ conversationId: conversation.id }, 'human mode — bot silent');
      return;
    }
    if (!settings.botEnabled || !settings.autoReplyEnabled) return;

    if (!isWithinBusinessHours(settings)) {
      const lastAway = await prisma.message.findFirst({
        where: { conversationId: conversation.id, direction: 'OUTBOUND', intent: 'AWAY', createdAt: { gt: new Date(Date.now() - 6 * 3600_000) } },
        select: { id: true },
      });
      if (!lastAway) {
        await queueReply(conversation.id, customer.id, msg.accountId, customer.phone, [{ text: settings.awayMessage }], 'AWAY');
      }
      return;
    }

    const replies = await buildReplies({
      text,
      detection,
      conversationId: conversation.id,
      customerId: customer.id,
      isNewCustomer: customer.isNew,
      contextProductId: conversation.contextProductId,
      settings,
      customerPhone: customer.phone,
      customerName: customer.name,
    });

    if (replies.length) {
      let finalReplies = replies;
      if (settings.aiReplyEnabled && aiConfigured()) {
        try {
          const recent = await getRecentMessages(conversation.id, 6);
          finalReplies = await Promise.all(replies.map(async (reply) => {
            if (!reply.text || reply.mediaUrl) return reply;
            return {
              ...reply,
              text: await rewriteGroundedReply(text, reply.text, recent.map((r) => ({ direction: r.direction, body: r.body }))),
            };
          }));
        } catch (e) {
          await logError('bot-engine.aiReply', e, { conversationId: conversation.id });
        }
      }
      await queueReply(conversation.id, customer.id, msg.accountId, customer.phone, finalReplies, detection.intent);
    }
  } catch (e) {
    await logError('bot-engine.inbound', e, { from: msg.from, id: msg.providerMessageId });
  }
}

interface BuildCtx {
  text: string;
  detection: IntentResult;
  conversationId: string;
  customerId: string;
  isNewCustomer: boolean;
  contextProductId: string | null;
  settings: Awaited<ReturnType<typeof getSettings>>;
  customerPhone: string;
  customerName: string | null;
}

async function buildReplies(ctx: BuildCtx): Promise<BotReply[]> {
  let { detection } = ctx;
  const { text, conversationId, customerId, contextProductId, settings } = ctx;

  // ── Optional AI assist for low-confidence messages only.
  let aiProductQuery: string | null = null;
  let aiClarification: string | null = null;
  if (settings.aiEnabled && aiConfigured() && detection.score < LOW_CONFIDENCE) {
    const recent = await getRecentMessages(conversationId, 8);
    const ctxProduct = contextProductId ? await getProductById(contextProductId) : null;
    const ai = await classifyWithAi(text, {
      recentMessages: recent.map((r) => ({ direction: r.direction, body: r.body })),
      contextProductName: ctxProduct?.name ?? null,
    });
    if (ai && ai.confidence > detection.score) {
      detection = { ...detection, intent: ai.intent, score: ai.confidence };
      aiProductQuery = ai.productQuery;
      aiClarification = ai.clarification;
    }
  }

  const rule = await prisma.automationRule.findUnique({ where: { intent: detection.intent } });
  if (rule && !rule.enabled) return [];
  if (rule?.handover) {
    await requestHumanHandover(conversationId, `Automation rule: ${detection.intent}`);
    return [{ text: rule.responseText }];
  }

  const { entities } = detection;

  /** Resolve the product this message is about: explicit mention > conversation context. */
  const resolveProduct = async (): Promise<{ product: Awaited<ReturnType<typeof getProductById>>; fromContext: boolean; alternatives: { name: string; price: unknown; url: string }[] }> => {
    const query = aiProductQuery ?? text;
    const { match, alternatives, ambiguous } = await findBestProduct(query);
    if (match && !ambiguous) {
      await setContextProduct(conversationId, match.product.id, { color: entities.color ?? undefined });
      await recordInterest(customerId, match.product.id, entities.sizes[0] ?? null, entities.color);
      return { product: match.product, fromContext: false, alternatives: [] };
    }
    if (match && ambiguous) {
      return { product: null, fromContext: false, alternatives: [match.product, ...alternatives.map((a) => a.product)] };
    }
    if (contextProductId) {
      const p = await getProductById(contextProductId);
      if (p) return { product: p, fromContext: true, alternatives: [] };
    }
    return { product: null, fromContext: false, alternatives: [] };
  };

  switch (detection.intent) {
    case 'GREETING': {
      const greeting = rule?.responseText ?? 'Assalamu Alaikum! SINZO-te apnake swagotom.\n\nKon product-ti dekhte chan? Product name likhe pathan, ami price, size ar available color janiye dibo.';
      return [{ text: greeting }];
    }

    case 'THANKS':
      return [{ text: rule?.responseText ?? 'Apnake dhonnobad! Aro kichu lagle bolben.' }];

    case 'HUMAN': {
      await requestHumanHandover(conversationId, 'Customer requested human agent');
      return [{ text: rule?.responseText ?? 'Thik ache, amader team-er ekjon ekhuni apnar sathe kotha bolben. Ektu wait korun.' }];
    }

    case 'DELIVERY':
      return rule?.responseText ? [{ text: rule.responseText }] : formatDelivery(settings);

    case 'PAYMENT':
      return formatPayment(settings);

    case 'TRACKING': {
      const order = await findOrderForCustomer(customerId, entities.orderNumber);
      if (!order) {
        return [{ text: 'Apnar phone number diye kono active order pelam na.\n\nOrder number thakle pathan, othoba amader team check kore janabe.' }];
      }
      return formatOrderStatus(order);
    }

    case 'ORDER': {
      const { product } = await resolveProduct();
      await addTag(customerId, SYSTEM_TAGS.INTERESTED);
      await requestHumanHandover(conversationId, 'Customer wants to place an order');
      const head = product ? `${product.name.trim()} — order confirm korte` : 'Order confirm korte';
      return [
        {
          text: `${head} nicher information gulo pathan:\n\n1. Apnar naam\n2. Full address\n3. Mobile number\n4. Size${product ? ` (available: ${product.variants.filter((v) => v.stock > 0).map((v) => v.size).filter(Boolean).join(', ') || 'N/A'})` : ''}\n\nAmader team ekhuni confirm kore dibe. Cash on Delivery available.`,
        },
      ];
    }

    case 'SIZE_CHART': {
      const { product } = await resolveProduct();
      if (!product) return [{ text: 'Kon product-er size chart lagbe? Product-er naam likhe pathan.' }];
      return formatSizeChart(product);
    }

    case 'SIZE_RECOMMEND': {
      const { product } = await resolveProduct();
      if (!product) {
        const measures = entities.heightCm && entities.weightKg ? ' Height/weight peyechi.' : '';
        return [{ text: `Kon product-er jonno size lagbe seta bolun.${measures} Product name likhe pathan, ami oi product-er available size theke suggest korbo.` }];
      }
      if (entities.heightCm || entities.weightKg) {
        await prisma.customer.update({
          where: { id: customerId },
          data: { ...(entities.heightCm ? { heightCm: entities.heightCm } : {}), ...(entities.weightKg ? { weightKg: entities.weightKg } : {}) },
        });
      }
      const saved = await prisma.customer.findUnique({ where: { id: customerId }, select: { heightCm: true, weightKg: true } });
      return formatSizeRecommendation(product, { heightCm: entities.heightCm ?? saved?.heightCm ?? null, weightKg: entities.weightKg ?? saved?.weightKg ?? null }, entities.color);
    }

    case 'PRICE': {
      const { product, alternatives } = await resolveProduct();
      if (!product) {
        if (alternatives.length) return formatProductList(alternatives, 'Kon ta bolchen?');
        return [{ text: 'Kon product-er price jante chan? Product-er naam likhe pathan.' }];
      }
      return formatPrice(product);
    }

    case 'SIZE': {
      const { product } = await resolveProduct();
      if (!product) return [{ text: 'Kon product-er size jante chan? Naam likhe pathan.' }];
      return formatSizes(product);
    }

    case 'COLOR': {
      const { product } = await resolveProduct();
      if (!product) return [{ text: 'Kon product-er color jante chan? Naam likhe pathan.' }];
      return formatColors(product);
    }

    case 'STOCK': {
      const { product, alternatives } = await resolveProduct();
      if (!product) {
        if (alternatives.length) return formatProductList(alternatives, 'Kon ta bolchen?');
        return [{ text: 'Kon product-er stock jante chan? Product name likhe pathan.' }];
      }
      if (entities.sizes.length) {
        await setContextProduct(conversationId, product.id, { size: entities.sizes[0] });
      }
      return formatStockCheck(product, entities.sizes, entities.color);
    }

    case 'PRODUCT': {
      const { product, alternatives } = await resolveProduct();
      if (product) return formatProductCard(product, { color: entities.color });
      if (alternatives.length) return formatProductList(alternatives, 'Ei product gulo pelam:');
      const results = await searchProducts(text, 5);
      if (results.length) return formatProductList(results.map((r) => r.product), 'Ei product gulo pelam:');
      return [{ text: 'Ei naame kono product pelam na. Amader sob product dekhte paren:\n\n' + settings.storeUrl + '/products' }];
    }

    case 'UNKNOWN':
    default: {
      if (aiClarification) return [{ text: aiClarification }];
      // Last resort: maybe the whole message is a product name.
      const results = await searchProducts(text, 3);
      if (results.length && results[0].score >= 40) {
        await setContextProduct(conversationId, results[0].product.id);
        await recordInterest(customerId, results[0].product.id);
        return formatProductCard(results[0].product, { color: entities.color });
      }
      return [
        {
          text: 'Ektu bujhte parlam na. Ei bishoy gulo te help korte pari:\n\n• Product price\n• Size ar size chart\n• Color ar stock\n• Delivery charge\n• Order ar tracking\n\nKi lagbe likhe pathan, othoba "agent" likhle amader team kotha bolbe.',
        },
      ];
    }
  }
}

async function findOrderForCustomer(customerId: string, orderNumber: string | null) {
  const where = orderNumber
    ? { OR: [{ orderNumber: orderNumber }, { externalId: orderNumber }], customerId }
    : { customerId, status: { notIn: ['DELIVERED', 'CANCELLED', 'RETURNED'] as const } };
  return prisma.order.findFirst({
    where: where as never,
    orderBy: { placedAt: 'desc' },
    include: { items: { select: { name: true, size: true, color: true, quantity: true } } },
  });
}

async function markCampaignReply(customerId: string) {
  try {
    const recent = await prisma.campaignMessage.findFirst({
      where: { customerId, status: { in: ['SENT', 'DELIVERED', 'READ'] }, sentAt: { gt: new Date(Date.now() - 7 * 86400_000) } },
      orderBy: { sentAt: 'desc' },
      select: { id: true, campaignId: true },
    });
    if (!recent) return;
    await prisma.campaignMessage.update({ where: { id: recent.id }, data: { status: 'REPLIED', repliedAt: new Date() } });
    await prisma.messageDeliveryEvent.create({ data: { campaignMessageId: recent.id, event: 'replied' } });
    await prisma.campaignAnalytics.upsert({
      where: { campaignId: recent.campaignId },
      create: { campaignId: recent.campaignId, replied: 1 },
      update: { replied: { increment: 1 } },
    });
  } catch (e) {
    await logError('bot-engine.campaignReply', e, { customerId });
  }
}

/** Queue bot replies with a human-like stagger; the worker does the sending. */
async function queueReply(
  conversationId: string,
  customerId: string,
  accountId: string,
  phone: string,
  replies: BotReply[],
  intent: string,
) {
  const settings = await getSettings();
  let offset = settings.messageDelayMs;
  for (const [i, reply] of replies.entries()) {
    await enqueueOutbound({
      accountId,
      customerId,
      conversationId,
      phone,
      category: 'SERVICE',
      kind: reply.mediaUrl ? (reply.mediaType === 'video' ? 'VIDEO' : reply.mediaType === 'document' ? 'DOCUMENT' : 'IMAGE') : 'TEXT',
      body: reply.mediaUrl ? (reply.caption ?? reply.text) : reply.text,
      mediaUrl: reply.mediaUrl ?? undefined,
      caption: reply.mediaUrl ? (reply.caption ?? reply.text) : undefined,
      scheduledAt: new Date(Date.now() + offset),
      idempotencyKey: idempotencyKey('bot', conversationId, intent, i, Date.now()),
      intent,
      isBot: true,
    });
    offset += settings.messageDelayMs + 600;
  }
}
