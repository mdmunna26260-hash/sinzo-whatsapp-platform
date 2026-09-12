import type { Prisma } from '@prisma/client';
import { prisma } from '../prisma';

export interface AudienceFilter {
  type?: 'all' | 'new' | 'existing' | 'repeat' | 'ordered' | 'never_ordered' | 'interested' | 'product_interest' | 'tag' | 'location' | 'custom';
  tags?: string[];
  productIds?: string[];
  city?: string;
  country?: string;
  minOrders?: number;
  maxOrders?: number;
  minSpent?: number;
  lastContactWithinDays?: number;
  search?: string;
}

/** Translate a saved audience filter into a Prisma where-clause. */
export function buildAudienceWhere(filter: AudienceFilter, excludeOptedOut = true): Prisma.CustomerWhereInput {
  const and: Prisma.CustomerWhereInput[] = [{ status: 'ACTIVE' }];
  if (excludeOptedOut) and.push({ optedOut: false });

  switch (filter.type) {
    case 'new':
      and.push({ totalOrders: 0, firstContactAt: { gte: new Date(Date.now() - 30 * 86400_000) } });
      break;
    case 'existing':
      and.push({ totalOrders: { gte: 1 } });
      break;
    case 'repeat':
      and.push({ totalOrders: { gte: 2 } });
      break;
    case 'ordered':
      and.push({ totalOrders: { gte: 1 } });
      break;
    case 'never_ordered':
      and.push({ totalOrders: 0 });
      break;
    case 'interested':
      and.push({ interests: { some: {} } });
      break;
    case 'product_interest':
      if (filter.productIds?.length) and.push({ interests: { some: { productId: { in: filter.productIds } } } });
      break;
    case 'tag':
      if (filter.tags?.length) and.push({ tags: { some: { tag: { name: { in: filter.tags } } } } });
      break;
    case 'location':
      if (filter.city) and.push({ city: { equals: filter.city, mode: 'insensitive' } });
      if (filter.country) and.push({ country: filter.country });
      break;
    case 'all':
    case 'custom':
    default:
      break;
  }

  // Extra refinements can combine with any base type.
  if (filter.type !== 'tag' && filter.tags?.length) and.push({ tags: { some: { tag: { name: { in: filter.tags } } } } });
  if (filter.minOrders !== undefined) and.push({ totalOrders: { gte: filter.minOrders } });
  if (filter.maxOrders !== undefined) and.push({ totalOrders: { lte: filter.maxOrders } });
  if (filter.minSpent !== undefined) and.push({ totalSpent: { gte: filter.minSpent } });
  if (filter.lastContactWithinDays)
    and.push({ lastContactAt: { gte: new Date(Date.now() - filter.lastContactWithinDays * 86400_000) } });
  if (filter.city && filter.type !== 'location') and.push({ city: { equals: filter.city, mode: 'insensitive' } });
  if (filter.search)
    and.push({ OR: [{ name: { contains: filter.search, mode: 'insensitive' } }, { phone: { contains: filter.search } }] });

  return { AND: and };
}

export async function countAudience(filter: AudienceFilter, excludeOptedOut = true) {
  const [included, optedOut] = await Promise.all([
    prisma.customer.count({ where: buildAudienceWhere(filter, excludeOptedOut) }),
    prisma.customer.count({ where: { AND: [buildAudienceWhere(filter, false), { optedOut: true }] } }),
  ]);
  return { total: included + (excludeOptedOut ? optedOut : 0), included, excluded: excludeOptedOut ? optedOut : 0 };
}

export async function listAudience(filter: AudienceFilter, excludeOptedOut = true, take = 5000) {
  return prisma.customer.findMany({
    where: buildAudienceWhere(filter, excludeOptedOut),
    select: { id: true, phone: true, name: true, optedOut: true },
    take,
    orderBy: { createdAt: 'desc' },
  });
}

export const SEGMENT_PRESETS: { id: NonNullable<AudienceFilter['type']>; label: string; description: string }[] = [
  { id: 'all', label: 'All contacts', description: 'Every active contact' },
  { id: 'new', label: 'New customers', description: 'First contact in last 30 days, no orders' },
  { id: 'existing', label: 'Existing customers', description: 'At least one order' },
  { id: 'repeat', label: 'Repeat customers', description: 'Two or more orders' },
  { id: 'never_ordered', label: 'Never ordered', description: 'Contacts with zero orders' },
  { id: 'interested', label: 'Interested customers', description: 'Showed interest in any product' },
  { id: 'product_interest', label: 'Specific product interest', description: 'Asked about selected products' },
  { id: 'tag', label: 'Specific tag', description: 'Contacts carrying selected tags' },
  { id: 'location', label: 'Location', description: 'Filter by city or country' },
];
