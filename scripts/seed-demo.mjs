/**
 * Demo data for evaluating the dashboard without a linked phone.
 *
 *   npm run seed:demo          # add demo data
 *   npm run seed:demo -- --reset   # remove demo data first
 *
 * Only touches rows tagged with source 'demo' (phones start with 8801700).
 * Products are NEVER faked — the catalog always comes from `npm run sync:products`.
 */
import { config } from 'dotenv';
config();

const reset = process.argv.includes('--reset');
const { prisma } = await import('../src/lib/prisma.ts');
const { ensureSystemTags, addTag, SYSTEM_TAGS } = await import('../src/lib/bot/conversation-service.ts');

const DEMO_PREFIX = '8801700';
const ago = (mins) => new Date(Date.now() - mins * 60_000);

if (reset) {
  const demo = await prisma.customer.findMany({ where: { phone: { startsWith: DEMO_PREFIX } }, select: { id: true } });
  const ids = demo.map((d) => d.id);
  await prisma.campaign.deleteMany({ where: { name: { startsWith: '[demo]' } } });
  await prisma.customer.deleteMany({ where: { id: { in: ids } } });
  console.log(`removed ${ids.length} demo customers`);
}

await ensureSystemTags();

const products = await prisma.product.findMany({ include: { variants: true, images: true }, orderBy: { name: 'asc' } });
if (products.length === 0) {
  console.error('No products in the catalog. Run `npm run sync:products` first.');
  process.exit(1);
}
const byName = (n) => products.find((p) => p.name.trim().toUpperCase().includes(n)) ?? products[0];

let account = await prisma.whatsAppAccount.findFirst({ where: { isDefault: true } });
if (!account) {
  account = await prisma.whatsAppAccount.create({
    data: { label: 'Primary', isDefault: true, provider: 'BAILEYS', status: 'DISCONNECTED' },
  });
}

const PEOPLE = [
  { n: '01', name: 'Rakib Hasan', city: 'Dhaka', tags: [SYSTEM_TAGS.INTERESTED], h: 174, w: 70 },
  { n: '02', name: 'Tanvir Ahmed', city: 'Dhaka', tags: [SYSTEM_TAGS.ORDERED], h: 168, w: 62 },
  { n: '03', name: 'Sadia Islam', city: 'Chattogram', tags: [SYSTEM_TAGS.REPEAT, SYSTEM_TAGS.VIP] },
  { n: '04', name: 'Mehedi Hasan', city: 'Dhaka', tags: [SYSTEM_TAGS.NEW] },
  { n: '05', name: 'Nusrat Jahan', city: 'Sylhet', tags: [SYSTEM_TAGS.INTERESTED] },
  { n: '06', name: 'Arif Chowdhury', city: 'Dhaka', tags: [SYSTEM_TAGS.ORDERED], h: 180, w: 84 },
  { n: '07', name: 'Sabbir Rahman', city: 'Khulna', tags: [SYSTEM_TAGS.NEW] },
  { n: '08', name: 'Farhana Akter', city: 'Dhaka', tags: [SYSTEM_TAGS.INTERESTED] },
  { n: '09', name: 'Imran Kabir', city: 'Rajshahi', tags: [] },
  { n: '10', name: 'Jubayer Alam', city: 'Dhaka', tags: [SYSTEM_TAGS.REPEAT] },
  { n: '11', name: 'Shakil Mahmud', city: 'Dhaka', tags: [] },
  { n: '12', name: 'Priya Das', city: 'Chattogram', tags: [SYSTEM_TAGS.OPTED_OUT], optedOut: true },
];

const customers = [];
for (const [i, p] of PEOPLE.entries()) {
  const phone = `${DEMO_PREFIX}${p.n}${(11 + i).toString().padStart(2, '0')}`;
  const c = await prisma.customer.upsert({
    where: { phone },
    create: {
      phone, name: p.name, city: p.city, source: 'demo', marketingConsent: !p.optedOut,
      consentSource: 'whatsapp', optedOut: !!p.optedOut, optedOutAt: p.optedOut ? ago(2000) : null,
      heightCm: p.h ?? null, weightKg: p.w ?? null,
      firstContactAt: ago(60 * 24 * (14 - i)), lastContactAt: ago(30 * (i + 1)),
    },
    update: { name: p.name, city: p.city },
  });
  for (const t of p.tags) await addTag(c.id, t);
  if (p.optedOut) {
    const hasOptOut = await prisma.optOut.findFirst({ where: { customerId: c.id } });
    if (!hasOptOut) {
      await prisma.optOut.create({
        data: { phone, customerId: c.id, keyword: 'STOP', source: 'customer', reason: 'Customer requested stop' },
      });
    }
  }
  customers.push(c);
}

/* ── Conversations with realistic Bangla / Banglish / English threads ── */
const THREADS = [
  {
    who: 0, product: 'FULL WHITE BAGGY', unread: 2, mode: 'BOT',
    msgs: [
      ['in', 'assalamualaikum', 'GREETING', 220],
      ['out', 'ওয়ালাইকুম আসসালাম! SINZO তে স্বাগতম 🙌\nকোন প্রোডাক্ট টি দেখতে চান?', 'GREETING', 219],
      ['in', 'full white baggy tar price koto?', 'PRICE', 216],
      ['out', 'FULL WHITE BAGGY\n\n৳900 (আগে ৳1300)\n\nAvailable sizes: 26, 28, 30, 32\n\nhttps://sinzooffcial.com/products/full-white-baggy', 'PRICE', 215],
      ['in', 'amar height 5\'8, weight 70kg. kon size nibo?', 'SIZE_RECOMMEND', 40],
      ['out', 'আপনার হাইট ও ওয়েট অনুযায়ী 30 সাইজ টি suitable hote pare 👖\n\nAvailable: 26, 28, 30, 32', 'SIZE_RECOMMEND', 39],
      ['in', 'size chart ta den', 'SIZE_CHART', 12],
    ],
  },
  {
    who: 4, product: 'FADE BLACK', unread: 1, mode: 'BOT',
    msgs: [
      ['in', 'fade black pant ache?', 'STOCK', 95],
      ['out', 'দুঃখিত, FADE BLACK এখন stock এ নেই 😔\n\nএকই রকম আছে: LIGHT GREY (৳1000) এবং ACID ICE BLUE (৳1000)', 'STOCK', 94],
      ['in', 'kobe ashbe?', 'UNKNOWN', 20],
    ],
  },
  {
    who: 1, product: 'LATHER JACKET', unread: 0, mode: 'HUMAN', status: 'PENDING',
    msgs: [
      ['in', 'lather jacket er price?', 'PRICE', 300],
      ['out', 'LATHER JACKET\n\n৳2850\n\nAvailable sizes: S, M, L, XL', 'PRICE', 299],
      ['in', 'bulk e 10 pcs nile discount hobe? ami ekta shop cholai', 'HUMAN', 180],
      ['out', 'একজন এজেন্ট আপনার সাথে কথা বলবেন 🙏', 'HUMAN', 179],
      ['agent', 'Assalamualaikum bhai, bulk order er jonno ami help korchi. 10 pcs e 12% discount dite parbo.', null, 170],
    ],
  },
  {
    who: 2, product: 'WHITE SHIRT', unread: 0, mode: 'BOT',
    msgs: [
      ['in', 'white shirt L size ache?', 'STOCK', 600],
      ['out', 'জি, WHITE SHIRT এর L সাইজ available আছে ✅\n\n৳700', 'STOCK', 599],
      ['in', 'delivery charge koto?', 'DELIVERY', 590],
      ['out', 'ঢাকার ভিতরে ৳70, ঢাকার বাইরে ৳130।\n৳4000+ অর্ডারে ডেলিভারি ফ্রি 🚚', 'DELIVERY', 589],
      ['in', 'ok order confirm', 'ORDER', 580],
      ['out', 'ধন্যবাদ! অর্ডার কনফার্ম করতে নাম, ঠিকানা ও মোবাইল নাম্বার দিন 📝', 'ORDER', 579],
    ],
  },
  {
    who: 5, product: 'ACID ICE BLUE', unread: 3, mode: 'BOT',
    msgs: [
      ['in', 'ei pant tar color gula ki ki ache', 'COLOR', 75],
      ['out', 'ACID ICE BLUE — ice blue color এ available।\n\nSizes: 36, 38, 40\n৳1000', 'COLOR', 74],
      ['in', 'bkash e payment kora jabe?', 'PAYMENT', 25],
      ['out', 'জি! Cash on Delivery, bKash এবং Nagad — সবগুলোতেই পেমেন্ট করতে পারবেন 💳', 'PAYMENT', 24],
      ['in', 'amar order ta koi ekhon?', 'TRACKING', 6],
    ],
  },
  {
    who: 9, unread: 0, mode: 'BOT',
    msgs: [
      ['in', 'thanks vai', 'THANKS', 1400],
      ['out', 'আপনাকেও ধন্যবাদ! আবার আসবেন 🙏', 'THANKS', 1399],
    ],
  },
];

let msgCount = 0;
for (const t of THREADS) {
  const customer = customers[t.who];
  const product = t.product ? byName(t.product) : null;
  const conv = await prisma.conversation.upsert({
    where: { customerId_accountId: { customerId: customer.id, accountId: account.id } },
    create: {
      customerId: customer.id, accountId: account.id, mode: t.mode ?? 'BOT', status: t.status ?? 'OPEN',
      unreadCount: t.unread, contextProductId: product?.id ?? null,
      lastMessageAt: ago(t.msgs[t.msgs.length - 1][3]),
      lastMessagePreview: String(t.msgs[t.msgs.length - 1][1]).slice(0, 120),
      lastIntent: t.msgs[t.msgs.length - 1][2] ?? null,
      handoverReason: t.mode === 'HUMAN' ? 'Customer asked for a human agent' : null,
      handoverAt: t.mode === 'HUMAN' ? ago(179) : null,
    },
    update: { unreadCount: t.unread, mode: t.mode ?? 'BOT' },
  });

  for (const [dir, body, intent, mins] of t.msgs) {
    const inbound = dir === 'in';
    const id = `demo-${conv.id}-${mins}`;
    await prisma.message.upsert({
      where: { accountId_waMessageId: { accountId: account.id, waMessageId: id } },
      create: {
        waMessageId: id, conversationId: conv.id, customerId: customer.id, accountId: account.id,
        direction: inbound ? 'INBOUND' : 'OUTBOUND', kind: 'TEXT',
        category: 'SERVICE', status: inbound ? 'RECEIVED' : 'READ',
        body, intent: intent ?? null, intentScore: intent ? 0.82 : null,
        isBot: dir === 'out', createdAt: ago(mins),
        sentAt: inbound ? null : ago(mins), deliveredAt: inbound ? null : ago(mins), readAt: inbound ? null : ago(mins - 0.5),
      },
      update: {},
    });
    msgCount++;
  }

  if (product) {
    await prisma.customerInterest.upsert({
      where: { customerId_productId: { customerId: customer.id, productId: product.id } },
      create: { customerId: customer.id, productId: product.id, hits: 3 },
      update: { hits: { increment: 1 } },
    });
  }
}

/* ── Orders ── */
const ORDERS = [
  { who: 1, product: 'WHITE SHIRT', size: 'L', qty: 1, status: 'DELIVERED', days: 9, courier: 'Pathao' },
  { who: 2, product: 'LATHER JACKET', size: 'M', qty: 1, status: 'SHIPPED', days: 2, courier: 'Steadfast' },
  { who: 2, product: 'BLACK POLO', size: 'L', qty: 2, status: 'DELIVERED', days: 25, courier: 'Pathao' },
  { who: 5, product: 'ACID ICE BLUE', size: '38', qty: 1, status: 'CONFIRMED', days: 0 },
  { who: 9, product: 'LIGHT GREY', size: '38', qty: 1, status: 'PENDING', days: 0 },
  { who: 6, product: 'FALME PATCHWORK', size: 'M', qty: 3, status: 'PROCESSING', days: 1 },
];

let orderCount = 0;
for (const [i, o] of ORDERS.entries()) {
  const customer = customers[o.who];
  const product = byName(o.product);
  const unit = Number(product.price);
  const sub = unit * o.qty;
  const fee = customer.city === 'Dhaka' ? 70 : 130;
  const orderNumber = `SZ${(90000000 + i).toString()}`;
  const exists = await prisma.order.findUnique({ where: { orderNumber } });
  if (exists) continue;
  await prisma.order.create({
    data: {
      orderNumber, customerId: customer.id, phone: customer.phone, customerName: customer.name,
      address: `House ${10 + i}, Road ${3 + i}`, city: customer.city, status: o.status,
      paymentMethod: i % 3 === 0 ? 'BKASH' : 'COD', subtotal: sub, deliveryFee: sub >= 4000 ? 0 : fee,
      discount: 0, total: sub + (sub >= 4000 ? 0 : fee),
      courier: o.courier ?? null, trackingCode: o.courier ? `${o.courier.slice(0, 2).toUpperCase()}${700000 + i}` : null,
      source: 'whatsapp', placedAt: ago(o.days * 1440 + 120),
      items: { create: [{ productId: product.id, name: product.name.trim(), size: o.size, quantity: o.qty, unitPrice: unit, total: sub, imageUrl: product.images[0]?.url ?? null }] },
    },
  });
  orderCount++;
}

for (const c of customers) {
  const agg = await prisma.order.aggregate({
    where: { customerId: c.id, status: { notIn: ['CANCELLED', 'RETURNED'] } },
    _count: true, _sum: { total: true },
  });
  await prisma.customer.update({ where: { id: c.id }, data: { totalOrders: agg._count, totalSpent: agg._sum.total ?? 0 } });
}

/* ── A completed campaign so the marketing dashboard has history ── */
const hero = byName('FULL WHITE BAGGY');
const campaignName = '[demo] Full White Baggy launch';
let campaign = await prisma.campaign.findFirst({ where: { name: campaignName } });
if (!campaign) {
  campaign = await prisma.campaign.create({
    data: {
      name: campaignName, type: 'MARKETING', status: 'COMPLETED', accountId: account.id, productId: hero.id,
      bodyText: 'Hi {{name}},\n\n{{product_name}} is back in stock at {{price}} 🔥\n\nAvailable sizes: {{size}}\n\nOrder now: {{product_url}}',
      linkUrl: hero.url, audienceFilter: { type: 'all' }, excludeOptedOut: true,
      audienceCount: 11, excludedCount: 1, startedAt: ago(2880), completedAt: ago(2820),
      createdAt: ago(3000),
    },
  });

  const targets = customers.filter((c) => !c.optedOut);
  const states = ['REPLIED', 'READ', 'READ', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'READ', 'SENT', 'FAILED', 'DELIVERED', 'READ'];
  for (const [i, c] of targets.entries()) {
    const st = states[i % states.length];
    await prisma.campaignMessage.create({
      data: {
        campaignId: campaign.id, customerId: c.id, phone: c.phone,
        renderedBody: `Hi ${c.name.split(' ')[0]},\n\nFULL WHITE BAGGY is back in stock at ৳900 🔥\n\nAvailable sizes: 26, 28, 30, 32\n\nOrder now: ${hero.url}`,
        status: st,
        sentAt: st === 'QUEUED' ? null : ago(2870 - i),
        deliveredAt: ['DELIVERED', 'READ', 'REPLIED'].includes(st) ? ago(2869 - i) : null,
        readAt: ['READ', 'REPLIED'].includes(st) ? ago(2860 - i) : null,
        repliedAt: st === 'REPLIED' ? ago(2840 - i) : null,
        error: st === 'FAILED' ? 'Recipient is not a WhatsApp user' : null,
      },
    });
  }

  const count = (s) => targets.filter((_, i) => states[i % states.length] === s).length;
  const replied = count('REPLIED'), read = count('READ'), delivered = count('DELIVERED'), failed = count('FAILED');
  await prisma.campaignAnalytics.upsert({
    where: { campaignId: campaign.id },
    create: {
      campaignId: campaign.id, audience: targets.length, queued: 0,
      sent: targets.length - failed, delivered: delivered + read + replied,
      read: read + replied, replied, failed, optedOut: 1,
    },
    update: {},
  });
}

const [cust, conv, msg, ord] = await Promise.all([
  prisma.customer.count(), prisma.conversation.count(), prisma.message.count(), prisma.order.count(),
]);
console.log(`\n  Demo data ready`);
console.log(`  ------------------------------------`);
console.log(`  customers:     ${cust}`);
console.log(`  conversations: ${conv}  (${msgCount} demo messages, ${msg} total)`);
console.log(`  orders:        ${ord} (+${orderCount} new)`);
console.log(`  campaigns:     1 completed with analytics`);
console.log(`  products:      ${products.length} (real, synced from sinzooffcial.com)\n`);

await prisma.$disconnect();
