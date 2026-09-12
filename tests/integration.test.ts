/**
 * Integration tests against a real PostgreSQL database using the real SINZO
 * catalog synced from the live site. Validates the end-to-end business flow.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { config } from 'dotenv';
config();

const { prisma } = await import('@/lib/prisma');
const { searchProducts, findBestProduct, getAvailability, isSizeAvailable, pickImage } = await import('@/lib/products/service');
const { recommendSize } = await import('@/lib/products/size-recommendation');
const { getOrCreateCustomer, getOrCreateConversation, optOutCustomer, requestHumanHandover, setConversationMode } = await import('@/lib/bot/conversation-service');
const { handleInboundMessage } = await import('@/lib/bot/engine');
const { formatSizeChart, formatProductCard } = await import('@/lib/bot/responder');
const { enqueueOutbound } = await import('@/lib/marketing/queue');
const { renderTemplate } = await import('@/lib/marketing/campaigns');
const { buildAudienceWhere } = await import('@/lib/marketing/segments');

const TEST_PHONE = '8801799000001';
let accountId: string;

beforeAll(async () => {
  const acc = await prisma.whatsAppAccount.upsert({
    where: { id: 'test-account' },
    create: { id: 'test-account', label: 'Test', provider: 'BAILEYS', status: 'CONNECTED' },
    update: { status: 'CONNECTED' },
  });
  accountId = acc.id;
  await prisma.customer.deleteMany({ where: { phone: { startsWith: '88017990' } } });
});

afterAll(async () => {
  await prisma.customer.deleteMany({ where: { phone: { startsWith: '88017990' } } });
  await prisma.$disconnect();
});

describe('product catalog (synced from live SINZO site)', () => {
  it('has synced products with real prices', async () => {
    const count = await prisma.product.count();
    expect(count).toBeGreaterThan(0);
    const p = await prisma.product.findFirst({ where: { isActive: true } });
    expect(Number(p!.price)).toBeGreaterThan(0);
    expect(p!.url).toContain('sinzooffcial.com');
  });

  it('searches products by Banglish colour + type', async () => {
    const results = await searchProducts('white baggy pant');
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].product.name.toUpperCase()).toContain('WHITE');
  });

  it('finds a product for "kalo shirt" (Bangla colour word)', async () => {
    const results = await searchProducts('kalo shirt');
    expect(results.length).toBeGreaterThan(0);
  });

  it('reports availability strictly from variant stock', async () => {
    const p = await prisma.product.findFirst({ where: { slug: 'full-white-baggy' }, include: { variants: true, images: true, sizeChart: true } });
    const av = getAvailability(p!);
    expect(av.sizes.length).toBeGreaterThan(0);
    for (const s of av.availableSizes) {
      expect(p!.variants.find(v => v.size === s)!.stock).toBeGreaterThan(0);
    }
  });

  it('marks a sold-out product as unavailable', async () => {
    const p = await prisma.product.findFirst({ where: { slug: 'fade-black' }, include: { variants: true, images: true, sizeChart: true } });
    if (p) expect(getAvailability(p).inStock).toBe(false);
  });

  it('exposes a product-specific size chart image', async () => {
    const p = await prisma.product.findFirst({ where: { slug: 'full-white-baggy' }, include: { variants: true, images: true, sizeChart: true } });
    expect(p!.sizeChart?.imageUrl).toBeTruthy();
    const replies = await formatSizeChart(p as never);
    expect(replies[0].mediaUrl).toBe(p!.sizeChart!.imageUrl);
    expect(replies[0].mediaType).toBe('image');
  });

  it('builds a product card with image, price and only available sizes', async () => {
    const p = await prisma.product.findFirst({ where: { slug: 'full-white-baggy' }, include: { variants: true, images: { orderBy: { position: 'asc' } }, sizeChart: true } });
    const [card] = formatProductCard(p as never);
    expect(card.mediaUrl).toContain('/api/media/');
    expect(card.text).toContain('৳');
    expect(card.text).toContain(p!.url);
    const av = getAvailability(p!);
    for (const s of av.sizes.filter(s => !av.availableSizes.includes(s))) {
      expect(card.text!.split('Available Sizes:')[1] ?? '').not.toContain(s);
    }
  });

  it('never recommends a size that is out of stock for the real product', async () => {
    const products = await prisma.product.findMany({ include: { variants: true } });
    for (const p of products) {
      for (const [h, w] of [[165, 55], [175, 70], [183, 95]] as const) {
        const rec = recommendSize({ product: p, measurements: { heightCm: h, weightKg: w } });
        if (rec.recommendedSize) {
          expect(isSizeAvailable(p, rec.recommendedSize), `${p.name} recommended unavailable ${rec.recommendedSize}`).toBe(true);
        }
      }
    }
  });
});

describe('CRM: customers and conversations', () => {
  it('creates a customer profile automatically and tags it New Customer', async () => {
    const c = await getOrCreateCustomer(TEST_PHONE, 'Rahim');
    expect(c.isNew).toBe(true);
    expect(c.name).toBe('Rahim');
    const tags = await prisma.customerTagLink.findMany({ where: { customerId: c.id }, include: { tag: true } });
    expect(tags.map(t => t.tag.name)).toContain('New Customer');
  });

  it('is idempotent on repeat contact', async () => {
    const again = await getOrCreateCustomer(TEST_PHONE, 'Rahim');
    expect(again.isNew).toBe(false);
    expect(await prisma.customer.count({ where: { phone: TEST_PHONE } })).toBe(1);
  });

  it('creates one conversation per customer+account', async () => {
    const c = await getOrCreateCustomer(TEST_PHONE);
    const a = await getOrCreateConversation(c.id, accountId);
    const b = await getOrCreateConversation(c.id, accountId);
    expect(a.id).toBe(b.id);
  });

  it('supports human handover and return to bot mode', async () => {
    const c = await getOrCreateCustomer(TEST_PHONE);
    const conv = await getOrCreateConversation(c.id, accountId);
    const h = await requestHumanHandover(conv.id, 'test');
    expect(h.mode).toBe('HUMAN');
    expect(h.status).toBe('HUMAN_REQUIRED');
    const back = await setConversationMode(conv.id, 'BOT');
    expect(back.mode).toBe('BOT');
  });
});

describe('end-to-end WhatsApp conversation', () => {
  const phone = '8801799000002';
  let convId: string;

  const inbound = (text: string, id: string) => handleInboundMessage({
    providerMessageId: id, accountId, from: phone, pushName: 'Karim', kind: 'TEXT', text, timestamp: new Date(),
  });

  it('handles product discovery -> price -> stock with conversation context', async () => {
    await inbound('white baggy pant ache?', 'm1');
    const cust = await prisma.customer.findUnique({ where: { phone } });
    expect(cust).toBeTruthy();
    const conv = await prisma.conversation.findFirst({ where: { customerId: cust!.id } });
    convId = conv!.id;
    expect(conv!.contextProductId).toBeTruthy();

    // "price?" with no product named must reuse the remembered product.
    await inbound('price?', 'm2');
    const jobs = await prisma.outboundJob.findMany({ where: { customerId: cust!.id }, orderBy: { createdAt: 'asc' } });
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    expect(jobs.some(j => j.body?.includes('৳'))).toBe(true);

    // A bare size question stays on the same product.
    await inbound('32 ache?', 'm3');
    const after = await prisma.outboundJob.findMany({ where: { customerId: cust!.id }, orderBy: { createdAt: 'asc' } });
    expect(after.length).toBeGreaterThan(jobs.length);
    expect(after.at(-1)!.body).toMatch(/32/);
  });

  it('sends the product-specific size chart image on "size chart den"', async () => {
    await inbound('size chart den', 'm4');
    const cust = await prisma.customer.findUnique({ where: { phone } });
    const job = await prisma.outboundJob.findFirst({ where: { customerId: cust!.id, kind: 'IMAGE' }, orderBy: { createdAt: 'desc' } });
    expect(job).toBeTruthy();
    expect(job!.mediaUrl).toContain('/api/media/');
  });

  it('recommends a size from height/weight and only offers available sizes', async () => {
    await inbound("amar height 5'9 weight 70kg", 'm5');
    const cust = await prisma.customer.findUnique({ where: { phone } });
    expect(cust!.heightCm).toBeGreaterThan(170);
    expect(cust!.weightKg).toBe(70);
    const job = await prisma.outboundJob.findFirst({ where: { customerId: cust!.id }, orderBy: { createdAt: 'desc' } });
    expect(job!.body).toMatch(/size|Size/);
    const product = await prisma.product.findFirst({ where: { slug: 'full-white-baggy' }, include: { variants: true } });
    const unavailable = product!.variants.filter(v => v.stock === 0).map(v => v.size);
    for (const s of unavailable) {
      expect(job!.body).not.toMatch(new RegExp(`${s} size suitable`));
    }
  });

  it('answers delivery questions from settings, not from AI', async () => {
    await inbound('delivery charge koto', 'm6');
    const cust = await prisma.customer.findUnique({ where: { phone } });
    const job = await prisma.outboundJob.findFirst({ where: { customerId: cust!.id }, orderBy: { createdAt: 'desc' } });
    expect(job!.body).toContain('Delivery Charge');
    expect(job!.body).toContain('৳');
  });

  it('switches to HUMAN mode when an agent is requested and stops replying', async () => {
    await inbound('agent er sathe kotha bolbo', 'm7');
    const conv = await prisma.conversation.findUnique({ where: { id: convId } });
    expect(conv!.mode).toBe('HUMAN');
    expect(conv!.status).toBe('HUMAN_REQUIRED');

    const before = await prisma.outboundJob.count({ where: { conversationId: convId } });
    await inbound('price koto?', 'm8');
    const after = await prisma.outboundJob.count({ where: { conversationId: convId } });
    expect(after).toBe(before); // bot stays silent in human mode
  });

  it('ignores duplicate provider message IDs (no double replies)', async () => {
    await setConversationMode(convId, 'BOT');
    const before = await prisma.message.count({ where: { conversationId: convId } });
    await inbound('price?', 'm9');
    const mid = await prisma.message.count({ where: { conversationId: convId } });
    await inbound('price?', 'm9'); // same provider id replayed
    const after = await prisma.message.count({ where: { conversationId: convId } });
    expect(mid).toBeGreaterThan(before);
    expect(after).toBe(mid);
  });

  it('logs every inbound and outbound message', async () => {
    const msgs = await prisma.message.findMany({ where: { conversationId: convId } });
    expect(msgs.some(m => m.direction === 'INBOUND')).toBe(true);
    expect(msgs.some(m => m.direction === 'OUTBOUND')).toBe(true);
    expect(msgs.every(m => m.intent !== undefined)).toBe(true);
  });
});

describe('opt-out and marketing safety', () => {
  const phone = '8801799000003';

  it('honours STOP, blocks future marketing, keeps transactional allowed', async () => {
    const c = await getOrCreateCustomer(phone, 'Sadia');
    await handleInboundMessage({ providerMessageId: 'o1', accountId, from: phone, kind: 'TEXT', text: 'STOP', timestamp: new Date() });
    const after = await prisma.customer.findUnique({ where: { phone } });
    expect(after!.optedOut).toBe(true);
    expect(await prisma.optOut.count({ where: { customerId: c.id } })).toBeGreaterThan(0);

    // Opted-out contacts are excluded from marketing audiences by default.
    const included = await prisma.customer.findMany({ where: buildAudienceWhere({ type: 'all' }, true), select: { id: true } });
    expect(included.map(x => x.id)).not.toContain(c.id);
    const unfiltered = await prisma.customer.findMany({ where: buildAudienceWhere({ type: 'all' }, false), select: { id: true } });
    expect(unfiltered.map(x => x.id)).toContain(c.id);
  });

  it('cancels queued marketing when a customer opts out', async () => {
    const c = await getOrCreateCustomer('8801799000004', 'Nadia');
    await enqueueOutbound({ accountId, customerId: c.id, phone: c.phone, category: 'MARKETING', kind: 'TEXT', body: 'promo', idempotencyKey: 'optout-test-1' });
    await optOutCustomer(c.id, { source: 'customer' });
    const job = await prisma.outboundJob.findUnique({ where: { idempotencyKey: 'optout-test-1' } });
    expect(job!.status).toBe('CANCELLED');
  });
});

describe('outbound queue', () => {
  it('deduplicates identical idempotency keys', async () => {
    const c = await getOrCreateCustomer('8801799000005');
    const key = 'dup-key-test';
    await enqueueOutbound({ accountId, customerId: c.id, phone: c.phone, category: 'SERVICE', kind: 'TEXT', body: 'hello', idempotencyKey: key });
    await enqueueOutbound({ accountId, customerId: c.id, phone: c.phone, category: 'SERVICE', kind: 'TEXT', body: 'hello', idempotencyKey: key });
    expect(await prisma.outboundJob.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it('prioritises service replies over marketing', async () => {
    const c = await getOrCreateCustomer('8801799000006');
    const svc = await enqueueOutbound({ accountId, customerId: c.id, phone: c.phone, category: 'SERVICE', kind: 'TEXT', body: 'svc', idempotencyKey: 'prio-svc' });
    const mkt = await enqueueOutbound({ accountId, customerId: c.id, phone: c.phone, category: 'MARKETING', kind: 'TEXT', body: 'mkt', idempotencyKey: 'prio-mkt' });
    expect(svc!.priority).toBeLessThan(mkt!.priority);
  });
});

describe('campaign personalization against real product data', () => {
  it('renders real price and URL, never placeholders', async () => {
    const { productVars } = await import('@/lib/marketing/campaigns');
    const p = await prisma.product.findFirst({ where: { slug: 'full-white-baggy' } });
    const vars = await productVars(p!.id);
    const out = renderTemplate('Hi {{name}},\n\n{{product_name}} — {{price}}\nSizes: {{size}}\n\n{{product_url}}', { name: 'Rahim', ...vars });
    expect(out).toContain('Rahim');
    expect(out).toContain('৳900');
    expect(out).toContain('sinzooffcial.com');
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('{{');
  });
});
