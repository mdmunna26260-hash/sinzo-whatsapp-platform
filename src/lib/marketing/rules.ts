import type { Prisma } from '@prisma/client';

/**
 * Audience rule engine (spec §3 + §4).
 *
 * Rules are a JSON tree of AND / OR / NOT groups over leaf conditions, compiled
 * down to a single Prisma where-clause so that filtering happens in Postgres
 * (spec §29) — customers are never loaded into Node just to be filtered.
 *
 * The safety floor in `compileAudience` is ANDed on unconditionally, so no rule
 * combination can ever reach an opted-out, blocked or archived customer
 * (spec §14).
 */

export type RuleField =
  | 'ordered'            // has at least one completed order
  | 'never_ordered'
  | 'order_count'        // { op, value }
  | 'total_spent'        // { op, value }
  | 'last_order_within'  // { days }
  | 'last_order_before'  // { days }
  | 'product'            // { productIds[] | titles[] }
  | 'category'           // { values[] }
  | 'size'               // { values[] }
  | 'color'              // { values[] }
  | 'area'               // { values[] } INSIDE_DHAKA | OUTSIDE_DHAKA
  | 'city'               // { value }
  | 'tag'                // { values[] }
  | 'source_system'      // { values[] } website | whatsapp | import | both
  | 'has_conversation'
  | 'product_interest'   // { productIds[] } — browsing/chat interest, not a purchase
  | 'marketing_consent'
  | 'wa_eligibility';     // { values[] } WHATSAPP_ELIGIBLE | NOT_ON_WHATSAPP | UNKNOWN | INVALID

export type Comparison = 'gte' | 'lte' | 'eq' | 'gt' | 'lt';

export interface RuleLeaf {
  field: RuleField;
  op?: Comparison;
  value?: number | string | boolean;
  values?: string[];
  days?: number;
}

export interface RuleGroup {
  op: 'AND' | 'OR' | 'NOT';
  children: RuleNode[];
}

export type RuleNode = RuleLeaf | RuleGroup;

export const isGroup = (n: RuleNode): n is RuleGroup =>
  typeof (n as RuleGroup).op === 'string' && Array.isArray((n as RuleGroup).children);

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

/** A purchase only counts when the order actually completed. */
const completedPurchase = (extra: Prisma.PurchaseFactWhereInput = {}): Prisma.CustomerWhereInput => ({
  purchases: { some: { completed: true, ...extra } },
});

function numericWhere(op: Comparison | undefined, value: number) {
  switch (op) {
    case 'lte': return { lte: value };
    case 'lt': return { lt: value };
    case 'gt': return { gt: value };
    case 'eq': return { equals: value };
    case 'gte':
    default: return { gte: value };
  }
}

function compileLeaf(leaf: RuleLeaf): Prisma.CustomerWhereInput | null {
  const vals = (leaf.values ?? []).map((v) => String(v).trim()).filter(Boolean);

  switch (leaf.field) {
    case 'ordered':
      return completedPurchase();

    case 'never_ordered':
      // Explicitly "no completed purchase", which is not the same as totalOrders=0
      // on a record that was never synced.
      return { purchases: { none: { completed: true } } };

    case 'order_count':
      return { totalOrders: numericWhere(leaf.op, Number(leaf.value ?? 1)) };

    case 'total_spent':
      return { totalSpent: numericWhere(leaf.op, Number(leaf.value ?? 0)) };

    case 'last_order_within':
      return { lastOrderAt: { gte: daysAgo(Number(leaf.days ?? 30)) } };

    case 'last_order_before':
      // Must have ordered at some point, but not recently.
      return { AND: [{ lastOrderAt: { not: null } }, { lastOrderAt: { lt: daysAgo(Number(leaf.days ?? 90)) } }] };

    case 'product': {
      if (!vals.length) return null;
      // Accept either external product ids or product titles.
      const ids = vals.filter((v) => /^\d+$/.test(v));
      const titles = vals.filter((v) => !/^\d+$/.test(v));
      const or: Prisma.PurchaseFactWhereInput[] = [];
      if (ids.length) or.push({ productExternalId: { in: ids } });
      for (const t of titles) or.push({ productTitle: { contains: t, mode: 'insensitive' } });
      return completedPurchase({ OR: or });
    }

    case 'category': {
      if (!vals.length) return null;
      return completedPurchase({ OR: vals.map((v) => ({ categoryName: { contains: v, mode: 'insensitive' as const } })) });
    }

    case 'size':
      if (!vals.length) return null;
      return completedPurchase({ size: { in: vals, mode: 'insensitive' } });

    case 'color':
      if (!vals.length) return null;
      return completedPurchase({ OR: vals.map((v) => ({ color: { contains: v, mode: 'insensitive' as const } })) });

    case 'area':
      if (!vals.length) return null;
      return { area: { in: vals } };

    case 'city':
      if (!leaf.value) return null;
      return { city: { equals: String(leaf.value), mode: 'insensitive' } };

    case 'tag':
      if (!vals.length) return null;
      return { tags: { some: { tag: { name: { in: vals } } } } };

    case 'source_system':
      if (!vals.length) return null;
      return { sourceSystem: { in: vals } };

    case 'has_conversation':
      return { conversations: { some: {} } };

    case 'product_interest':
      if (!vals.length) return null;
      return { interests: { some: { product: { OR: [{ externalId: { in: vals } }, { name: { in: vals } }] } } } };

    case 'marketing_consent':
      return { marketingConsent: leaf.value !== false };

    case 'wa_eligibility': {
      if (!vals.length) return null;
      // OPTED_OUT is derived from Customer.optedOut, not stored on the enum column.
      const optedOut = vals.includes('OPTED_OUT');
      const stored = vals.filter((v) => v !== 'OPTED_OUT');
      const or: Prisma.CustomerWhereInput[] = [];
      if (stored.length) or.push({ waEligibility: { in: stored as never[] } });
      if (optedOut) or.push({ optedOut: true });
      return or.length === 1 ? or[0] : { OR: or };
    }

    default:
      return null;
  }
}

/** Compile a rule tree into a Prisma where-clause (no safety floor applied). */
export function compileRules(node: RuleNode | null | undefined): Prisma.CustomerWhereInput | null {
  if (!node) return null;

  if (isGroup(node)) {
    const parts = node.children.map(compileRules).filter((p): p is Prisma.CustomerWhereInput => p !== null);
    if (!parts.length) return null;
    if (node.op === 'AND') return parts.length === 1 ? parts[0] : { AND: parts };
    if (node.op === 'OR') return parts.length === 1 ? parts[0] : { OR: parts };
    // NOT negates the conjunction of its children.
    return { NOT: parts.length === 1 ? parts[0] : { AND: parts } };
  }

  return compileLeaf(node);
}

export interface CompileOptions {
  /** Marketing campaigns must exclude opted-out contacts; transactional need not. */
  excludeOptedOut?: boolean;
  /** Drop numbers confirmed to be absent from WhatsApp (default true). */
  excludeNotOnWhatsApp?: boolean;
}

/**
 * Compile rules and AND on the non-negotiable safety floor.
 * Callers cannot opt out of ACTIVE-status or blocked-contact filtering.
 */
export function compileAudience(rules: RuleNode | null | undefined, opts: CompileOptions = {}): Prisma.CustomerWhereInput {
  const { excludeOptedOut = true, excludeNotOnWhatsApp = true } = opts;
  const floor: Prisma.CustomerWhereInput[] = [{ status: 'ACTIVE' }];
  if (excludeOptedOut) floor.push({ optedOut: false });
  // A number the provider confirmed is not on WhatsApp can never receive a
  // message, so it is dropped from every recipient list.
  if (excludeNotOnWhatsApp) {
    floor.push({ waEligibility: { notIn: ['NOT_ON_WHATSAPP', 'INVALID'] } });
  }

  const compiled = compileRules(rules);
  if (compiled) floor.push(compiled);
  return { AND: floor };
}

/** Human-readable summary of a rule tree, for audit logs and the UI. */
export function describeRules(node: RuleNode | null | undefined): string {
  if (!node) return 'All active customers';
  if (isGroup(node)) {
    const inner = node.children.map(describeRules).filter(Boolean);
    if (!inner.length) return '';
    if (node.op === 'NOT') return `NOT (${inner.join(' AND ')})`;
    return inner.length === 1 ? inner[0] : `(${inner.join(` ${node.op} `)})`;
  }
  const l = node;
  const list = (l.values ?? []).join(', ');
  switch (l.field) {
    case 'ordered': return 'has completed an order';
    case 'never_ordered': return 'never ordered';
    case 'order_count': return `order count ${l.op ?? 'gte'} ${l.value}`;
    case 'total_spent': return `total spent ${l.op ?? 'gte'} ৳${l.value}`;
    case 'last_order_within': return `ordered within ${l.days} days`;
    case 'last_order_before': return `last order older than ${l.days} days`;
    case 'product': return `bought product: ${list}`;
    case 'category': return `bought category: ${list}`;
    case 'size': return `bought size: ${list}`;
    case 'color': return `bought colour: ${list}`;
    case 'area': return `area: ${list}`;
    case 'city': return `city: ${l.value}`;
    case 'tag': return `tagged: ${list}`;
    case 'source_system': return `source: ${list}`;
    case 'has_conversation': return 'has chatted on WhatsApp';
    case 'product_interest': return `interested in: ${list}`;
    case 'marketing_consent': return l.value === false ? 'no marketing consent' : 'gave marketing consent';
    case 'wa_eligibility': return `WhatsApp status: ${list}`;
    default: return '';
  }
}

/** Ready-made audiences from spec §3, exposed as one-click presets. */
export const PRESET_AUDIENCES: { id: string; name: string; description: string; rules: RuleNode }[] = [
  { id: 'previous_customers', name: 'Previous Customers', description: 'Placed at least one completed order', rules: { field: 'ordered' } },
  { id: 'repeat_customers', name: 'Repeat Customers', description: '2 or more completed orders', rules: { op: 'AND', children: [{ field: 'ordered' }, { field: 'order_count', op: 'gte', value: 2 }] } },
  { id: 'never_ordered', name: 'Never Ordered', description: 'Known contacts with no completed order', rules: { field: 'never_ordered' } },
  { id: 'recent_30', name: 'Recent Customers (30 days)', description: 'Ordered in the last 30 days', rules: { field: 'last_order_within', days: 30 } },
  { id: 'recent_90', name: 'Recent Customers (90 days)', description: 'Ordered in the last 90 days', rules: { field: 'last_order_within', days: 90 } },
  { id: 'inactive_90', name: 'Inactive 90+ Days', description: 'Last order more than 90 days ago', rules: { field: 'last_order_before', days: 90 } },
  { id: 'inactive_180', name: 'Inactive 180+ Days', description: 'Last order more than 180 days ago', rules: { field: 'last_order_before', days: 180 } },
  { id: 'lapsed_1y', name: 'Lapsed (1 year+)', description: 'Last order more than a year ago', rules: { field: 'last_order_before', days: 365 } },
  { id: 'dhaka', name: 'Dhaka Customers', description: 'Delivered inside Dhaka', rules: { field: 'area', values: ['INSIDE_DHAKA'] } },
  { id: 'outside_dhaka', name: 'Outside Dhaka', description: 'Delivered outside Dhaka', rules: { field: 'area', values: ['OUTSIDE_DHAKA'] } },
  { id: 'high_value', name: 'High Value (৳5,000+)', description: 'Lifetime spend over ৳5,000', rules: { field: 'total_spent', op: 'gte', value: 5000 } },
  { id: 'vip', name: 'VIP (৳10,000+)', description: 'Lifetime spend over ৳10,000', rules: { field: 'total_spent', op: 'gte', value: 10000 } },
];
