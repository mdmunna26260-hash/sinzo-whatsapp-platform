import { handler, ok, fail } from '@/lib/server/api';
import { getProductById, getProductBySlug, getAvailability } from '@/lib/products/service';
import { prisma } from '@/lib/prisma';
export const runtime = 'nodejs';
export const GET = handler(async ({ params }) => {
  const product = (await getProductById(params.id)) ?? (await getProductBySlug(params.id));
  if (!product) return fail('Product not found', 404);
  const generic = product.sizeChart ? null : await prisma.sizeChart.findFirst({ where: { isGeneric: true } });
  return ok({
    productId: product.id,
    productName: product.name,
    sizeChart: product.sizeChart ?? generic,
    isProductSpecific: !!product.sizeChart,
    availableSizes: getAvailability(product).availableSizes,
  });
});
