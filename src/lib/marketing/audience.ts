import { prisma } from '../prisma';
import { normalizePhone } from '../phone';
import { compileAudience, compileRules, describeRules, type RuleNode } from './rules';

/**
 * Audience preview (spec §5). Returns the exact counts an admin must confirm
 * before a campaign can be created — nothing is ever sent from here.
 */
export interface AudiencePreview {
  description: string;
  matching: number;
  excluded: { optedOut: number; blocked: number; invalidNumbers: number; notOnWhatsApp: number; total: number };
  eligible: number;
  sample: AudienceSampleRow[];
}

export interface AudienceSampleRow {
  id: string;
  name: string | null;
  phone: string;
  totalOrders: number;
  totalSpent: number;
  lastOrderAt: string | null;
  area: string | null;
  sourceSystem: string;
}

const SAMPLE_SIZE = 25;

/**
 * Count how many customers the rules match *before* safety exclusions, then how
 * many fall away for each reason. Every count is a database aggregate.
 */
export async function previewAudience(rules: RuleNode | null, sampleSize = SAMPLE_SIZE): Promise<AudiencePreview> {
  const compiled = compileRules(rules);
  // "Matching" = the rules alone, ignoring the safety floor, so the admin can
  // see how many contacts were removed for protection reasons.
  const rulesOnly = compiled ?? {};

  const [matching, optedOut, blocked, notOnWhatsApp, invalidFlagged] = await Promise.all([
    prisma.customer.count({ where: rulesOnly }),
    prisma.customer.count({ where: { AND: [rulesOnly, { optedOut: true }] } }),
    prisma.customer.count({ where: { AND: [rulesOnly, { optedOut: false }, { status: { not: 'ACTIVE' } }] } }),
    prisma.customer.count({
      where: { AND: [rulesOnly, { optedOut: false }, { status: 'ACTIVE' }, { waEligibility: 'NOT_ON_WHATSAPP' }] },
    }),
    prisma.customer.count({
      where: { AND: [rulesOnly, { optedOut: false }, { status: 'ACTIVE' }, { waEligibility: 'INVALID' }] },
    }),
  ]);

  const eligibleWhere = compileAudience(rules, { excludeOptedOut: true });

  // Invalid numbers are detected by normalising, which cannot be expressed in
  // SQL — scan only the already-safe set, selecting just the phone column.
  const phones = await prisma.customer.findMany({ where: eligibleWhere, select: { phone: true } });
  // `phones` already excludes NOT_ON_WHATSAPP/INVALID via the safety floor, so
  // this catches anything that fails normalisation but was never flagged.
  const unparseable = phones.filter((p) => !normalizePhone(p.phone).ok).length;
  const invalidNumbers = unparseable + invalidFlagged;

  const eligible = Math.max(0, phones.length - unparseable);

  const sampleRows = await prisma.customer.findMany({
    where: eligibleWhere,
    select: {
      id: true, name: true, phone: true, totalOrders: true, totalSpent: true,
      lastOrderAt: true, area: true, sourceSystem: true,
    },
    orderBy: [{ totalSpent: 'desc' }, { lastOrderAt: 'desc' }],
    take: sampleSize,
  });

  return {
    description: describeRules(rules),
    matching,
    excluded: {
      optedOut, blocked, invalidNumbers, notOnWhatsApp,
      total: optedOut + blocked + invalidNumbers + notOnWhatsApp,
    },
    eligible,
    sample: sampleRows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone,
      totalOrders: r.totalOrders,
      totalSpent: Number(r.totalSpent),
      lastOrderAt: r.lastOrderAt?.toISOString() ?? null,
      area: r.area,
      sourceSystem: r.sourceSystem,
    })),
  };
}

/** Count only — used when refreshing a saved audience. */
export async function countAudience(rules: RuleNode | null): Promise<number> {
  return prisma.customer.count({ where: compileAudience(rules, { excludeOptedOut: true }) });
}

/**
 * Stream eligible customer ids in batches so a large campaign never loads the
 * whole audience into memory (spec §29).
 */
export async function* iterateAudience(
  rules: RuleNode | null,
  batchSize = 500,
): AsyncGenerator<{ id: string; phone: string; name: string | null }[]> {
  const where = compileAudience(rules, { excludeOptedOut: true });
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.customer.findMany({
      where,
      select: { id: true, phone: true, name: true },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (!batch.length) return;
    yield batch;
    if (batch.length < batchSize) return;
    cursor = batch[batch.length - 1].id;
  }
}

/** Full 360° view of one customer for the audience preview panel (spec §11). */
export async function customerHistory(customerId: string) {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: {
      id: true, name: true, phone: true, email: true, area: true, city: true,
      totalOrders: true, totalSpent: true, optedOut: true, optedOutAt: true,
      marketingConsent: true, sourceSystem: true, externalId: true,
      lastOrderAt: true, firstOrderAt: true, lastContactAt: true, preferredSize: true,
    },
  });
  if (!customer) return null;

  const [purchases, campaigns, conversation, optOuts] = await Promise.all([
    prisma.purchaseFact.findMany({
      where: { customerId },
      orderBy: { orderedAt: 'desc' },
      take: 50,
      select: {
        productTitle: true, categoryName: true, size: true, color: true, qty: true,
        lineTotal: true, orderedAt: true, orderCode: true, orderStatus: true, completed: true,
      },
    }),
    prisma.campaignMessage.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, status: true, createdAt: true, campaign: { select: { id: true, name: true } } },
    }),
    prisma.conversation.findFirst({
      where: { customerId },
      orderBy: { lastMessageAt: 'desc' },
      select: {
        id: true, mode: true, status: true, lastMessageAt: true,
        messages: { orderBy: { createdAt: 'desc' }, take: 10, select: { direction: true, body: true, createdAt: true } },
      },
    }),
    prisma.optOut.findMany({ where: { customerId }, orderBy: { createdAt: 'desc' }, take: 5 }),
  ]);

  const sizes = [...new Set(purchases.map((p) => p.size).filter(Boolean))];
  const colors = [...new Set(purchases.map((p) => p.color).filter(Boolean))];
  const categories = [...new Set(purchases.map((p) => p.categoryName).filter(Boolean))];

  return {
    customer: { ...customer, totalSpent: Number(customer.totalSpent) },
    purchases: purchases.map((p) => ({ ...p, lineTotal: Number(p.lineTotal) })),
    purchasedSizes: sizes,
    purchasedColors: colors,
    purchasedCategories: categories,
    campaigns,
    conversation: conversation
      ? { ...conversation, messages: [...conversation.messages].reverse() }
      : null,
    optOuts,
  };
}
