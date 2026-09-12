import { handler, ok, fail } from '@/lib/server/api';
import { getProductById, getProductBySlug, getAvailability } from '@/lib/products/service';
export const runtime = 'nodejs';
export const GET = handler(async ({ params }) => {
  const product = (await getProductById(params.id)) ?? (await getProductBySlug(params.id));
  if (!product) return fail('Product not found', 404);
  return ok({ ...product, availability: getAvailability(product) });
});
