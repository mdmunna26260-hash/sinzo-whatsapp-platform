import { prisma } from '../prisma';
import { normalizePhone } from '../phone';
import { scoped, logError } from '../logger';
import {
  commerceConfigured,
  countCommerce,
  fetchCommerceCustomers,
  fetchCommerceOrderItems,
  COMPLETED_ORDER_STATUSES,
  type CommerceOrderItemRow,
} from './gateway';

const log = scoped('commerce.sync');
const PAGE = 500;

export interface CommerceSyncResult {
  customersSeen: number;
  customersCreated: number;
  customersUpdated: number;
  customersSkipped: number;
  itemsSeen: number;
  itemsUpserted: number;
  itemsSkipped: number;
  durationMs: number;
  errors: string[];
}

const isCompleted = (status: string) =>
  (COMPLETED_ORDER_STATUSES as readonly string[]).includes((status ?? '').toUpperCase());

/**
 * Project the ecommerce customer + order-item data into the CRM.
 *
 * This is a projection, not a copy of the storefront schema: only the fields
 * that audience rules need are mirrored, and the ecommerce DB remains the
 * source of truth (spec §30). Re-running is safe — every write is an upsert
 * keyed on the external id, so nothing is duplicated.
 *
 * Conversation history, tags, opt-out status and campaign history already held
 * in the CRM are never overwritten (spec §13).
 */
export async function syncCommerceData(): Promise<CommerceSyncResult> {
  const started = Date.now();
  const res: CommerceSyncResult = {
    customersSeen: 0, customersCreated: 0, customersUpdated: 0, customersSkipped: 0,
    itemsSeen: 0, itemsUpserted: 0, itemsSkipped: 0, durationMs: 0, errors: [],
  };
  if (!commerceConfigured()) {
    res.errors.push('COMMERCE_DATABASE_URL is not configured');
    res.durationMs = Date.now() - started;
    return res;
  }

  // ── Pass 1: customers ────────────────────────────────────────────────────
  const totalCustomers = await countCommerce('Customer');
  for (let offset = 0; offset < totalCustomers; offset += PAGE) {
    const rows = await fetchCommerceCustomers(offset, PAGE);
    for (const row of rows) {
      res.customersSeen++;
      // The storefront stores local numbers ("01982076812"); the CRM stores
      // E.164 without '+'. Matching must always go through normalisation so a
      // website customer and a WhatsApp contact never become two records.
      const phone = normalizePhone(row.phone);
      if (!phone.ok) { res.customersSkipped++; continue; }

      const externalId = String(row.id);
      const existing = await prisma.customer.findFirst({
        where: { OR: [{ externalId }, { phone: phone.phone }] },
        select: { id: true, name: true, email: true, externalId: true, sourceSystem: true },
      });

      if (!existing) {
        await prisma.customer.create({
          data: {
            phone: phone.phone,
            externalId,
            name: row.name?.trim() || null,
            email: row.email?.trim() || null,
            area: row.area ?? null,
            addressText: row.address ?? null,
            city: row.area === 'INSIDE_DHAKA' ? 'Dhaka' : null,
            source: 'website',
            sourceSystem: 'website',
            syncedAt: new Date(),
            firstContactAt: row.createdAt ?? new Date(),
          },
        });
        res.customersCreated++;
      } else {
        await prisma.customer.update({
          where: { id: existing.id },
          data: {
            externalId,
            // Never blank out a name the CRM already learned from WhatsApp.
            name: existing.name ?? (row.name?.trim() || null),
            email: existing.email ?? (row.email?.trim() || null),
            area: row.area ?? undefined,
            addressText: row.address ?? undefined,
            city: row.area === 'INSIDE_DHAKA' ? 'Dhaka' : undefined,
            sourceSystem: existing.sourceSystem === 'whatsapp' ? 'both' : existing.sourceSystem,
            syncedAt: new Date(),
          },
        });
        res.customersUpdated++;
      }
    }
  }

  // ── Pass 2: order items → PurchaseFact ───────────────────────────────────
  const totalItems = await countCommerce('OrderItem');
  const touched = new Set<string>();

  for (let offset = 0; offset < totalItems; offset += PAGE) {
    let rows: CommerceOrderItemRow[];
    try {
      rows = await fetchCommerceOrderItems(offset, PAGE);
    } catch (err) {
      await logError('commerce.sync.items', err, { offset });
      res.errors.push(err instanceof Error ? err.message : String(err));
      break;
    }

    for (const row of rows) {
      res.itemsSeen++;
      const phone = normalizePhone(row.customerPhone);
      if (!phone.ok) { res.itemsSkipped++; continue; }

      const customer = await prisma.customer.findFirst({
        where: { OR: [{ externalId: String(row.customerId) }, { phone: phone.phone }] },
        select: { id: true },
      });
      if (!customer) { res.itemsSkipped++; continue; }

      const qty = Number(row.qty ?? 1) || 1;
      const price = Number(row.price ?? 0) || 0;
      const data = {
        customerId: customer.id,
        externalOrderId: String(row.orderId),
        orderCode: row.orderCode ?? null,
        orderStatus: (row.orderStatus ?? '').toUpperCase(),
        completed: isCompleted(row.orderStatus),
        productExternalId: row.productId != null ? String(row.productId) : null,
        productTitle: (row.productTitle ?? '').trim() || 'Unknown',
        productSlug: row.productSlug ?? null,
        categoryName: row.categoryName?.trim() || null,
        size: (row.size ?? '').trim(),
        color: (row.color ?? '').trim(),
        qty,
        price,
        lineTotal: price * qty,
        area: row.orderArea ?? null,
        orderedAt: row.orderedAt ?? new Date(),
        syncedAt: new Date(),
      };

      await prisma.purchaseFact.upsert({
        where: { externalItemId: String(row.itemId) },
        create: { externalItemId: String(row.itemId), ...data },
        update: data,
      });
      res.itemsUpserted++;
      touched.add(customer.id);
    }
  }

  // ── Pass 3: roll up per-customer aggregates used by the rule builder ─────
  for (const customerId of touched) {
    const facts = await prisma.purchaseFact.findMany({
      where: { customerId, completed: true },
      select: { externalOrderId: true, lineTotal: true, orderedAt: true },
    });
    const orderIds = new Set(facts.map((f) => f.externalOrderId));
    const spent = facts.reduce((sum, f) => sum + Number(f.lineTotal), 0);
    const dates = facts.map((f) => f.orderedAt.getTime());
    await prisma.customer.update({
      where: { id: customerId },
      data: {
        totalOrders: orderIds.size,
        totalSpent: spent,
        lastOrderAt: dates.length ? new Date(Math.max(...dates)) : null,
        firstOrderAt: dates.length ? new Date(Math.min(...dates)) : null,
      },
    });
  }

  res.durationMs = Date.now() - started;
  log.info(res, 'commerce sync finished');
  return res;
}
