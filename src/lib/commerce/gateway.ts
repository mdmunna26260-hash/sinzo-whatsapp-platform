import { PrismaClient } from '@prisma/client';
import { env } from '../env';
import { scoped } from '../logger';

const log = scoped('commerce');

/**
 * Read-only gateway to the SINZO ecommerce database.
 *
 * The storefront DB is the source of truth for customers, orders and products
 * (spec §30) and is LIVE — this module therefore issues SELECT statements only.
 * It deliberately does not map the ecommerce tables into the Prisma schema:
 * doing so would make it far too easy to write to them by accident.
 *
 * When COMMERCE_DATABASE_URL is unset the whole feature degrades gracefully and
 * the CRM keeps working on its own data.
 */

declare global {
  // eslint-disable-next-line no-var
  var __sinzoCommerce: PrismaClient | undefined;
}

export function commerceConfigured(): boolean {
  return !!env().COMMERCE_DATABASE_URL;
}

function client(): PrismaClient {
  const url = env().COMMERCE_DATABASE_URL;
  if (!url) throw new Error('COMMERCE_DATABASE_URL is not configured');
  if (!global.__sinzoCommerce) {
    global.__sinzoCommerce = new PrismaClient({ datasources: { db: { url } } });
    log.info('commerce gateway initialised (read-only)');
  }
  return global.__sinzoCommerce;
}

/** Guard: refuse to run anything that is not a plain read. */
function assertReadOnly(sql: string) {
  const forbidden = /\b(insert|update|delete|drop|truncate|alter|create|grant|revoke|copy)\b/i;
  if (forbidden.test(sql)) {
    throw new Error('commerce gateway is read-only — write statement rejected');
  }
}

export async function commerceQuery<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
  assertReadOnly(sql);
  return client().$queryRawUnsafe<T[]>(sql, ...params);
}

export async function commerceHealth(): Promise<{ ok: boolean; error?: string; counts?: Record<string, number> }> {
  if (!commerceConfigured()) return { ok: false, error: 'not configured' };
  try {
    const [row] = await commerceQuery<Record<string, bigint>>(`
      SELECT (SELECT count(*) FROM "Customer") AS customers,
             (SELECT count(*) FROM "Order") AS orders,
             (SELECT count(*) FROM "OrderItem") AS items,
             (SELECT count(*) FROM "Product") AS products`);
    return {
      ok: true,
      counts: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)])),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Order states that count as a real purchase for segmentation. */
export const COMPLETED_ORDER_STATUSES = ['CONFIRMED', 'SHIPPED', 'DELIVERED', 'COMPLETED'] as const;

export interface CommerceCustomerRow {
  id: number;
  phone: string | null;
  name: string | null;
  email: string | null;
  address: string | null;
  area: string | null;
  createdAt: Date;
}

export interface CommerceOrderItemRow {
  itemId: number;
  orderId: number;
  orderCode: string | null;
  orderStatus: string;
  orderArea: string | null;
  orderTotal: number;
  orderedAt: Date;
  customerId: number;
  customerPhone: string | null;
  customerName: string | null;
  productId: number | null;
  productTitle: string;
  productSlug: string | null;
  categoryName: string | null;
  size: string | null;
  color: string | null;
  qty: number;
  price: number;
}

/** Every customer in the storefront, paged. */
export async function fetchCommerceCustomers(offset: number, limit: number): Promise<CommerceCustomerRow[]> {
  return commerceQuery<CommerceCustomerRow>(
    `SELECT id, phone, name, email, address, area, "createdAt"
       FROM "Customer"
      ORDER BY id
      OFFSET $1 LIMIT $2`,
    offset,
    limit,
  );
}

/**
 * Order lines joined to customer + product + category. `OrderItem.variant`
 * holds the size label; `ProductVariant` is joined for the authoritative
 * size/colour pair when the line carries a variantId.
 */
export async function fetchCommerceOrderItems(offset: number, limit: number): Promise<CommerceOrderItemRow[]> {
  return commerceQuery<CommerceOrderItemRow>(
    `SELECT oi.id            AS "itemId",
            o.id             AS "orderId",
            o.code           AS "orderCode",
            o.status         AS "orderStatus",
            o.area           AS "orderArea",
            o.total          AS "orderTotal",
            o."createdAt"    AS "orderedAt",
            o."customerId"   AS "customerId",
            c.phone          AS "customerPhone",
            c.name           AS "customerName",
            oi."productId"   AS "productId",
            COALESCE(NULLIF(TRIM(oi.title), ''), p.title, 'Unknown') AS "productTitle",
            p.slug           AS "productSlug",
            cat.name         AS "categoryName",
            COALESCE(NULLIF(TRIM(pv.size), ''), NULLIF(TRIM(oi.variant), '')) AS size,
            NULLIF(TRIM(COALESCE(pv.color, p."colorName")), '')               AS color,
            oi.qty           AS qty,
            oi.price         AS price
       FROM "OrderItem" oi
       JOIN "Order" o           ON o.id = oi."orderId"
       JOIN "Customer" c        ON c.id = o."customerId"
       LEFT JOIN "Product" p    ON p.id = oi."productId"
       LEFT JOIN "Category" cat ON cat.id = p."categoryId"
       LEFT JOIN "ProductVariant" pv ON pv.id = oi."variantId"
      WHERE o."customerId" IS NOT NULL
      ORDER BY oi.id
      OFFSET $1 LIMIT $2`,
    offset,
    limit,
  );
}

export async function countCommerce(table: 'Customer' | 'OrderItem'): Promise<number> {
  const [row] = await commerceQuery<{ n: bigint }>(`SELECT count(*) AS n FROM "${table}"`);
  return Number(row?.n ?? 0);
}

/**
 * Orders created after a given time, used for campaign attribution. Returns the
 * raw attribution blob so the caller can look for a campaign token.
 */
export async function fetchRecentCommerceOrders(since: Date): Promise<
  { id: number; code: string | null; phone: string | null; total: number; status: string; attribution: string | null; createdAt: Date }[]
> {
  return commerceQuery(
    `SELECT id, code, phone, total, status, attribution, "createdAt"
       FROM "Order"
      WHERE "createdAt" >= $1
      ORDER BY "createdAt" DESC
      LIMIT 2000`,
    since,
  );
}
