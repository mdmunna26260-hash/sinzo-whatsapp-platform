import { handler, ok } from '@/lib/server/api';
import { searchProducts } from '@/lib/products/service';
export const runtime = 'nodejs';
export const GET = handler(async ({ req }) => {
  const q = new URL(req.url).searchParams.get('q') ?? '';
  const results = await searchProducts(q, 10);
  return ok(results.map((r) => ({ score: r.score, product: r.product })));
});
