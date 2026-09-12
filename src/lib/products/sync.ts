import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { logError, scoped } from '../logger';
import { getProductSource, type SourceProduct } from './source';

const log = scoped('product-sync');

function buildSearchText(p: SourceProduct): string {
  const sizes = p.variants.map((v) => v.size).filter(Boolean);
  const colors = [...new Set(p.variants.map((v) => v.color).filter(Boolean))];
  return [p.name, p.slug.replace(/-/g, ' '), p.category, p.sku, ...colors, ...sizes]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

async function upsertProduct(sp: SourceProduct) {
  const data = {
    slug: sp.slug,
    name: sp.name.trim(),
    description: sp.description ?? null,
    shortDesc: sp.shortDesc ?? null,
    sku: sp.sku ?? null,
    category: sp.category ?? null,
    categorySlug: sp.categorySlug ?? null,
    price: new Prisma.Decimal(sp.price),
    comparePrice: sp.comparePrice != null ? new Prisma.Decimal(sp.comparePrice) : null,
    stock: sp.stock,
    inStock: sp.stock > 0 || sp.variants.some((v) => v.stock > 0),
    url: sp.url,
    searchText: buildSearchText(sp),
    isActive: true,
    lastSyncedAt: new Date(),
  };

  const existing = await prisma.product.findUnique({ where: { externalId: sp.externalId }, select: { id: true } });

  const product = await prisma.product.upsert({
    where: { externalId: sp.externalId },
    create: { externalId: sp.externalId, ...data },
    update: data,
  });

  // Replace child collections atomically; catalogs are small so this is cheap and keeps state exact.
  await prisma.$transaction([
    prisma.productImage.deleteMany({ where: { productId: product.id } }),
    prisma.productImage.createMany({
      data: sp.images.map((im, i) => ({
        productId: product.id,
        url: im.url,
        alt: im.alt ?? sp.name,
        position: i,
        isPrimary: i === 0,
        color: im.color ?? null,
      })),
    }),
  ]);

  const seen = new Set<string>();
  for (const v of sp.variants) {
    const key = `${v.size ?? ''}|${v.color ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await prisma.productVariant.upsert({
      where: { productId_size_color: { productId: product.id, size: v.size ?? '', color: v.color ?? '' } },
      create: {
        productId: product.id,
        externalId: v.externalId ?? null,
        size: v.size ?? '',
        color: v.color ?? '',
        stock: v.stock,
        price: v.price != null ? new Prisma.Decimal(v.price) : null,
        imageUrl: v.imageUrl ?? null,
      },
      update: {
        externalId: v.externalId ?? null,
        stock: v.stock,
        price: v.price != null ? new Prisma.Decimal(v.price) : null,
        imageUrl: v.imageUrl ?? null,
      },
    });
  }
  // Drop variants that disappeared upstream.
  const keep = [...seen].map((k) => k.split('|'));
  const all = await prisma.productVariant.findMany({ where: { productId: product.id }, select: { id: true, size: true, color: true } });
  const stale = all.filter((v) => !keep.some(([s, c]) => v.size === s && v.color === c)).map((v) => v.id);
  if (stale.length) await prisma.productVariant.deleteMany({ where: { id: { in: stale } } });

  if (sp.sizeChart?.imageUrl || sp.sizeChart?.html || sp.sizeChart?.guideText) {
    await prisma.sizeChart.upsert({
      where: { productId: product.id },
      create: {
        productId: product.id,
        imageUrl: sp.sizeChart.imageUrl ?? null,
        chartUrl: sp.sizeChart.chartUrl ?? null,
        html: sp.sizeChart.html ?? null,
        guideText: sp.sizeChart.guideText ?? null,
        isGeneric: false,
      },
      update: {
        imageUrl: sp.sizeChart.imageUrl ?? null,
        chartUrl: sp.sizeChart.chartUrl ?? null,
        html: sp.sizeChart.html ?? null,
        guideText: sp.sizeChart.guideText ?? null,
        isGeneric: false,
      },
    });
  } else {
    await prisma.sizeChart.deleteMany({ where: { productId: product.id, isGeneric: false } });
  }

  return { created: !existing, productId: product.id };
}

export interface SyncResult {
  runId: string;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  seen: number;
  created: number;
  updated: number;
  failed: number;
  durationMs: number;
  errors: string[];
}

let running = false;

/** Full catalog sync. Guarded so overlapping triggers cannot pile up on a small VPS. */
export async function syncProducts(trigger: 'manual' | 'schedule' | 'webhook' = 'manual'): Promise<SyncResult> {
  if (running) throw new Error('A product sync is already running');
  running = true;
  const startedAt = Date.now();
  const source = getProductSource();
  const run = await prisma.syncRun.create({ data: { source: source.name, trigger, status: 'RUNNING' } });
  const errors: string[] = [];
  let created = 0;
  let updated = 0;
  let failed = 0;
  let slugs: string[] = [];

  try {
    slugs = await source.listProductSlugs();
    log.info({ count: slugs.length, source: source.name }, 'discovered products');

    // Small concurrency pool: fast enough, gentle on the storefront.
    const CONCURRENCY = 4;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, slugs.length) }, async () => {
      while (cursor < slugs.length) {
        const slug = slugs[cursor++];
        try {
          const sp = await source.fetchProduct(slug);
          if (!sp) {
            await prisma.product.updateMany({ where: { slug }, data: { isActive: false } });
            continue;
          }
          const r = await upsertProduct(sp);
          if (r.created) created++;
          else updated++;
        } catch (e) {
          failed++;
          const msg = `${slug}: ${e instanceof Error ? e.message : String(e)}`;
          errors.push(msg);
          log.warn({ slug, err: msg }, 'product sync failed');
        }
      }
    });
    await Promise.all(workers);

    const status = failed === 0 ? 'SUCCESS' : created + updated > 0 ? 'PARTIAL' : 'FAILED';
    await prisma.syncRun.update({
      where: { id: run.id },
      data: {
        status,
        productsSeen: slugs.length,
        created,
        updated,
        failed,
        finishedAt: new Date(),
        error: errors.length ? errors.slice(0, 20).join('\n') : null,
      },
    });
    return { runId: run.id, status, seen: slugs.length, created, updated, failed, durationMs: Date.now() - startedAt, errors };
  } catch (e) {
    await logError('product-sync', e, { trigger });
    await prisma.syncRun.update({
      where: { id: run.id },
      data: { status: 'FAILED', finishedAt: new Date(), error: e instanceof Error ? e.message : String(e), productsSeen: slugs.length, created, updated, failed },
    });
    return { runId: run.id, status: 'FAILED', seen: slugs.length, created, updated, failed, durationMs: Date.now() - startedAt, errors: [String(e)] };
  } finally {
    running = false;
  }
}

export const isSyncRunning = () => running;
