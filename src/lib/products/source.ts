import { env } from '../env';
import { scoped } from '../logger';
import { extractFlight, findObjectByKey, findStringByKey } from './rsc';

const log = scoped('product-source');

/** Canonical product shape the rest of the platform depends on. */
export interface SourceProduct {
  externalId: string;
  slug: string;
  name: string;
  description?: string | null;
  shortDesc?: string | null;
  sku?: string | null;
  category?: string | null;
  categorySlug?: string | null;
  price: number;
  comparePrice?: number | null;
  stock: number;
  url: string;
  images: { url: string; alt?: string | null; color?: string | null }[];
  variants: { externalId?: string | null; size?: string | null; color?: string | null; stock: number; price?: number | null; imageUrl?: string | null }[];
  sizeChart?: { imageUrl?: string | null; chartUrl?: string | null; html?: string | null; guideText?: string | null } | null;
}

/**
 * Transport-agnostic contract. Today it is backed by the storefront; when SINZO
 * exposes an official API (SINZO_API_URL + SINZO_API_KEY) the ApiProductSource
 * takes over with zero changes to the sync service or bot.
 */
export interface ProductSource {
  readonly name: string;
  listProductSlugs(): Promise<string[]>;
  fetchProduct(slug: string): Promise<SourceProduct | null>;
  healthy(): Promise<boolean>;
}

const UA = 'SINZO-WhatsApp-Platform/1.0 (+product-sync)';

async function httpGet(url: string, init: RequestInit = {}, timeoutMs = 20000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, ...(init.headers ?? {}) },
      cache: 'no-store',
    });
  } finally {
    clearTimeout(t);
  }
}

function absolutize(base: string, url?: string | null): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${base.replace(/\/$/, '')}${url.startsWith('/') ? '' : '/'}${url}`;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Reads the storefront's own structured server payload (not DOM scraping). */
export class WebsiteProductSource implements ProductSource {
  readonly name = 'sinzo-website';
  constructor(private base = env().SINZO_SITE_URL) {}

  async healthy(): Promise<boolean> {
    try {
      const r = await httpGet(`${this.base}/api/health`, {}, 8000);
      return r.ok;
    } catch {
      return false;
    }
  }

  async listProductSlugs(): Promise<string[]> {
    const res = await httpGet(`${this.base}/sitemap.xml`, {}, 20000);
    if (!res.ok) throw new Error(`sitemap ${res.status}`);
    const xml = await res.text();
    const slugs = new Set<string>();
    for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      const u = m[1];
      const hit = /\/products\/([^/?#]+)/.exec(u);
      if (hit) slugs.add(decodeURIComponent(hit[1]));
    }
    return [...slugs];
  }

  async fetchProduct(slug: string): Promise<SourceProduct | null> {
    const url = `${this.base}/products/${encodeURIComponent(slug)}`;
    const res = await httpGet(url, {}, 25000);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`product ${slug}: HTTP ${res.status}`);

    const flight = extractFlight(await res.text());
    if (!flight) throw new Error(`product ${slug}: empty payload`);

    const p = findObjectByKey<Record<string, any>>(flight, 'product');
    if (!p || !p.slug) {
      log.warn({ slug }, 'no structured product object in payload');
      return null;
    }

    const sizeChartImage = absolutize(this.base, findStringByKey(flight, 'sizeChartImage'));
    const sizeChartHtml = findStringByKey(flight, 'sizeChartHtml');
    const categoryName: string | null = p.categoryName ?? null;

    const variants = Array.isArray(p.variants)
      ? p.variants.map((v: any) => ({
          externalId: v.id != null ? String(v.id) : null,
          size: v.size ? String(v.size).trim() : null,
          color: v.color ? String(v.color).trim() : p.colorName ? String(p.colorName).trim() : null,
          stock: num(v.stock) ?? 0,
          price: num(v.price),
          imageUrl: absolutize(this.base, v.image),
        }))
      : [];

    const images = Array.isArray(p.images)
      ? p.images
          .map((im: any) => ({ url: absolutize(this.base, im.url)!, alt: im.alt ?? p.title, color: p.colorName ?? null }))
          .filter((im: any) => !!im.url)
      : [];
    const colorImage = absolutize(this.base, p.colorImage);
    if (colorImage && !images.some((i: any) => i.url === colorImage)) {
      images.push({ url: colorImage, alt: p.title, color: p.colorName ?? null });
    }

    const totalVariantStock = variants.reduce((s: number, v: any) => s + (v.stock || 0), 0);

    return {
      externalId: String(p.id ?? p.slug),
      slug: String(p.slug),
      name: String(p.title ?? p.slug).trim(),
      description: p.description ?? null,
      shortDesc: p.shortDesc ?? null,
      sku: p.sku ?? null,
      category: categoryName,
      categorySlug: categoryName ? categoryName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : null,
      price: num(p.price) ?? 0,
      comparePrice: num(p.comparePrice),
      stock: num(p.stock) ?? totalVariantStock,
      url,
      images,
      variants,
      sizeChart:
        sizeChartImage || sizeChartHtml
          ? { imageUrl: sizeChartImage, chartUrl: sizeChartImage, html: sizeChartHtml, guideText: null }
          : null,
    };
  }
}

/** Official SINZO API adapter — activated by setting SINZO_API_URL. */
export class ApiProductSource implements ProductSource {
  readonly name = 'sinzo-api';
  constructor(private base = env().SINZO_API_URL, private apiKey = env().SINZO_API_KEY) {}

  private headers(): Record<string, string> {
    return this.apiKey ? { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' } : { Accept: 'application/json' };
  }

  async healthy(): Promise<boolean> {
    try {
      const r = await httpGet(`${this.base.replace(/\/$/, '')}/health`, { headers: this.headers() }, 8000);
      return r.ok;
    } catch {
      return false;
    }
  }

  async listProductSlugs(): Promise<string[]> {
    const res = await httpGet(`${this.base.replace(/\/$/, '')}/products?limit=500`, { headers: this.headers() }, 25000);
    if (!res.ok) throw new Error(`api products ${res.status}`);
    const json: any = await res.json();
    const rows: any[] = json.data ?? json.products ?? json.items ?? (Array.isArray(json) ? json : []);
    return rows.map((r) => String(r.slug ?? r.handle ?? r.id)).filter(Boolean);
  }

  async fetchProduct(slug: string): Promise<SourceProduct | null> {
    const res = await httpGet(`${this.base.replace(/\/$/, '')}/products/${encodeURIComponent(slug)}`, { headers: this.headers() }, 25000);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`api product ${slug}: HTTP ${res.status}`);
    const j: any = await res.json();
    const p = j.data ?? j.product ?? j;
    const site = env().SINZO_SITE_URL;
    return {
      externalId: String(p.id ?? p.slug),
      slug: String(p.slug ?? slug),
      name: String(p.title ?? p.name),
      description: p.description ?? null,
      shortDesc: p.shortDesc ?? p.short_description ?? null,
      sku: p.sku ?? null,
      category: p.categoryName ?? p.category?.name ?? null,
      categorySlug: p.categorySlug ?? p.category?.slug ?? null,
      price: num(p.price) ?? 0,
      comparePrice: num(p.comparePrice ?? p.compare_price ?? p.mrp),
      stock: num(p.stock) ?? 0,
      url: p.url ?? `${site}/products/${p.slug ?? slug}`,
      images: (p.images ?? []).map((im: any) => ({
        url: absolutize(site, typeof im === 'string' ? im : im.url)!,
        alt: typeof im === 'string' ? p.title : im.alt,
        color: typeof im === 'string' ? null : im.color ?? null,
      })),
      variants: (p.variants ?? []).map((v: any) => ({
        externalId: v.id != null ? String(v.id) : null,
        size: v.size ?? null,
        color: v.color ?? null,
        stock: num(v.stock) ?? 0,
        price: num(v.price),
        imageUrl: absolutize(site, v.image ?? v.imageUrl),
      })),
      sizeChart: p.sizeChart
        ? {
            imageUrl: absolutize(site, p.sizeChart.imageUrl ?? p.sizeChartImage),
            chartUrl: p.sizeChart.url ?? null,
            html: p.sizeChart.html ?? null,
            guideText: p.sizeChart.guideText ?? p.sizeGuideText ?? null,
          }
        : p.sizeChartImage
          ? { imageUrl: absolutize(site, p.sizeChartImage), chartUrl: null, html: null, guideText: p.sizeGuideText ?? null }
          : null,
    };
  }
}

export function getProductSource(): ProductSource {
  const { SINZO_API_URL } = env();
  return SINZO_API_URL ? new ApiProductSource() : new WebsiteProductSource();
}
