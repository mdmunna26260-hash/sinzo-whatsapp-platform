import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';

export type ProductWithRelations = Awaited<ReturnType<typeof getProductById>>;

const INCLUDE = {
  images: { orderBy: { position: 'asc' } },
  variants: { orderBy: [{ size: 'asc' }, { color: 'asc' }] },
  sizeChart: true,
} satisfies Prisma.ProductInclude;

/** A product row with images, variants and its size chart loaded. */
export type FullProduct = Prisma.ProductGetPayload<{ include: typeof INCLUDE }>;

export async function getProductById(id: string) {
  return prisma.product.findUnique({ where: { id }, include: INCLUDE });
}

export async function getProductBySlug(slug: string) {
  return prisma.product.findUnique({ where: { slug }, include: INCLUDE });
}

/** Colour vocabulary: English + Bangla + Banglish so "kalo pant" resolves. */
export const COLOR_SYNONYMS: Record<string, string[]> = {
  black: ['black', 'kalo', 'কালো', 'blk'],
  white: ['white', 'shada', 'sada', 'সাদা'],
  blue: ['blue', 'nil', 'neel', 'নীল', 'denim blue'],
  'ice blue': ['ice blue', 'acid ice blue', 'acid blue'],
  grey: ['grey', 'gray', 'ash', 'ছাই', 'ashe'],
  beige: ['beige', 'kheyri', 'cream'],
  red: ['red', 'lal', 'লাল'],
  green: ['green', 'sobuj', 'সবুজ'],
  brown: ['brown', 'badami', 'বাদামি'],
  olive: ['olive'],
  navy: ['navy'],
};

/** Product-type vocabulary. */
export const CATEGORY_SYNONYMS: Record<string, string[]> = {
  pant: ['pant', 'pants', 'jeans', 'jean', 'denim', 'প্যান্ট', 'trouser', 'trousers', 'baggy', 'straight', 'stright', 'wide leg', 'wideleg'],
  shirt: ['shirt', 'শার্ট', 'shart'],
  't-shirt': ['t-shirt', 'tshirt', 't shirt', 'tee', 'টিশার্ট'],
  polo: ['polo', 'পোলো'],
  jacket: ['jacket', 'lather jacket', 'leather jacket', 'জ্যাকেট'],
};

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'ache', 'ase', 'achhe', 'koto', 'kt', 'dam', 'price', 'ki', 'kii', 'den', 'dao', 'den na',
  'vai', 'bhai', 'apu', 'plz', 'please', 'ta', 'ti', 'er', 'ar', 'amar', 'ami', 'kore', 'korbo', 'hobe', 'for', 'me', 'i',
  'want', 'need', 'show', 'send', 'and', 'or', 'of', 'to', 'koto taka', 'taka',
]);

export function normalizeQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text: string): string[] {
  return normalizeQuery(text)
    .split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Canonical colour mentioned in free text, if any. */
export function detectColor(text: string): string | null {
  const n = normalizeQuery(text);
  for (const [canonical, words] of Object.entries(COLOR_SYNONYMS)) {
    if (words.some((w) => new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(n))) return canonical;
  }
  return null;
}

export function detectCategory(text: string): string | null {
  const n = normalizeQuery(text);
  for (const [canonical, words] of Object.entries(CATEGORY_SYNONYMS)) {
    if (words.some((w) => n.includes(w))) return canonical;
  }
  return null;
}

/** Sizes mentioned in text: waist numbers (26-46) and letter sizes. */
export function detectSizes(text: string): string[] {
  const out = new Set<string>();
  const n = normalizeQuery(text);
  for (const m of n.matchAll(/\b(2[4-9]|3\d|4[0-6])\b/g)) out.add(m[1]);
  for (const m of n.matchAll(/\b(xxxl|xxl|xl|l|m|s|xs)\b/g)) out.add(m[1].toUpperCase());
  return [...out];
}

export interface ProductMatch {
  product: NonNullable<Awaited<ReturnType<typeof getProductById>>>;
  score: number;
}

/**
 * Ranked product search over the synced catalog. Deterministic and cheap —
 * no external calls, so it works when the AI layer is disabled.
 */
export async function searchProducts(query: string, limit = 5): Promise<ProductMatch[]> {
  const q = normalizeQuery(query);
  if (!q) return [];
  const qTokens = tokens(query);
  const color = detectColor(query);
  const category = detectCategory(query);

  const candidates = await prisma.product.findMany({
    where: { isActive: true },
    include: INCLUDE,
    orderBy: { updatedAt: 'desc' },
    take: 300,
  });

  const scored: ProductMatch[] = [];
  for (const p of candidates) {
    const hay = `${p.searchText} ${p.name.toLowerCase()} ${p.slug.replace(/-/g, ' ')}`;
    let score = 0;

    if (hay.includes(q)) score += 60;
    for (const t of qTokens) {
      if (hay.includes(t)) score += 14;
      else if (t.length > 4 && [...hay.split(/\s+/)].some((w) => levenshtein(w, t) <= 1)) score += 8;
    }
    if (color) {
      const colorWords = COLOR_SYNONYMS[color] ?? [color];
      const variantColors = p.variants.map((v) => v.color.toLowerCase()).join(' ');
      if (colorWords.some((w) => hay.includes(w) || variantColors.includes(w))) score += 30;
    }
    if (category) {
      const catWords = CATEGORY_SYNONYMS[category] ?? [category];
      if (catWords.some((w) => hay.includes(w) || (p.category ?? '').toLowerCase().includes(w))) score += 18;
    }
    if (score > 0) {
      if (p.inStock) score += 5;
      scored.push({ product: p, score });
    }
  }

  return scored.sort((a, b) => b.score - a.score || Number(b.product.price) - Number(a.product.price)).slice(0, limit);
}

/** Best single match, or null when the search is too ambiguous to act on. */
export async function findBestProduct(query: string): Promise<{ match: ProductMatch | null; alternatives: ProductMatch[]; ambiguous: boolean }> {
  const results = await searchProducts(query, 5);
  if (!results.length) return { match: null, alternatives: [], ambiguous: false };
  const [top, second] = results;
  const ambiguous = !!second && second.score >= top.score * 0.85 && top.score < 60;
  return { match: top, alternatives: results.slice(1), ambiguous };
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Variant rows store '' (not null) for "not applicable". */
export type VariantLike = { size: string; color: string; stock: number };

export interface Availability {
  sizes: string[];
  availableSizes: string[];
  colors: string[];
  availableColors: string[];
  inStock: boolean;
}

/** Availability derived strictly from synced variant rows — never guessed. */
export function getAvailability(product: { stock: number; inStock: boolean; variants: VariantLike[] }): Availability {
  const sizes = [...new Set(product.variants.map((v) => v.size).filter((s): s is string => !!s))];
  const availableSizes = [...new Set(product.variants.filter((v) => v.stock > 0 && v.size).map((v) => v.size))];
  const colors = [...new Set(product.variants.map((v) => v.color).filter((c): c is string => !!c))];
  const availableColors = [...new Set(product.variants.filter((v) => v.stock > 0 && v.color).map((v) => v.color))];
  const inStock = product.variants.length ? product.variants.some((v) => v.stock > 0) : product.stock > 0;
  return {
    sizes: sortSizes(sizes),
    availableSizes: sortSizes(availableSizes),
    colors,
    availableColors,
    inStock,
  };
}

const LETTER_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];

export function sortSizes(sizes: string[]): string[] {
  return [...sizes].sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    const ia = LETTER_ORDER.indexOf(a.toUpperCase());
    const ib = LETTER_ORDER.indexOf(b.toUpperCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (!Number.isNaN(na)) return -1;
    if (!Number.isNaN(nb)) return 1;
    return a.localeCompare(b);
  });
}

/** Is a specific size (optionally in a colour) actually purchasable right now? */
export function isSizeAvailable(product: { variants: VariantLike[] }, size: string, color?: string | null): boolean {
  const s = size.trim().toLowerCase();
  return product.variants.some(
    (v) => v.size.toLowerCase() === s && v.stock > 0 && (!color || v.color.toLowerCase() === color.trim().toLowerCase()),
  );
}

/** Primary image, preferring a variant image matching the requested colour. */
export function pickImage(
  product: { images: { url: string; color: string | null; isPrimary: boolean }[]; variants: { color: string; imageUrl: string | null }[] },
  color?: string | null,
): string | null {
  if (color) {
    const c = color.toLowerCase();
    const variantImg = product.variants.find((v) => v.color.toLowerCase().includes(c) && v.imageUrl)?.imageUrl;
    if (variantImg) return variantImg;
    const img = product.images.find((i) => (i.color ?? '').toLowerCase().includes(c));
    if (img) return img.url;
  }
  return product.images.find((i) => i.isPrimary)?.url ?? product.images[0]?.url ?? null;
}

export async function listProducts(opts: { page?: number; pageSize?: number; q?: string; category?: string; inStockOnly?: boolean } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 20));
  const where = {
    isActive: true,
    ...(opts.category ? { categorySlug: opts.category } : {}),
    ...(opts.inStockOnly ? { inStock: true } : {}),
    ...(opts.q
      ? { OR: [{ name: { contains: opts.q, mode: 'insensitive' as const } }, { searchText: { contains: opts.q.toLowerCase() } }] }
      : {}),
  };
  const [items, total] = await Promise.all([
    prisma.product.findMany({ where, include: INCLUDE, orderBy: { updatedAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.product.count({ where }),
  ]);
  return { items, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}
