import { prisma } from '../prisma';
import { getAvailability, isSizeAvailable, pickImage, sortSizes } from '../products/service';
import { formatRecommendation, recommendSize, type BodyMeasurements } from '../products/size-recommendation';
import type { BotSettings } from './settings';

type ProductFull = NonNullable<Awaited<ReturnType<typeof import('../products/service').getProductById>>>;

export interface BotReply {
  text?: string;
  mediaUrl?: string | null;
  mediaType?: 'image' | 'video' | 'document';
  caption?: string;
}

const bdt = (n: number | string) => `৳${Number(n).toLocaleString('en-BD', { maximumFractionDigits: 0 })}`;

/**
 * Every string below is composed from live DB values. The AI layer may choose
 * WHICH responder runs, but never authors prices, stock, sizes or fees.
 */
export function formatProductCard(product: ProductFull, opts: { color?: string | null } = {}): BotReply[] {
  const av = getAvailability(product);
  const price = Number(product.price);
  const compare = product.comparePrice ? Number(product.comparePrice) : null;
  const hasDiscount = compare !== null && compare > price;

  const lines: string[] = [product.name.trim()];
  lines.push('');
  lines.push(hasDiscount ? `Price: ${bdt(price)}  (${bdt(compare!)} theke)` : `Price: ${bdt(price)}`);
  if (hasDiscount) {
    const off = Math.round(((compare! - price) / compare!) * 100);
    lines.push(`Save ${bdt(compare! - price)} (${off}% off)`);
  }

  if (!av.inStock) {
    lines.push('');
    lines.push('Status: Ekhon stock out. Restock hole janabo.');
  } else {
    if (av.availableSizes.length) {
      lines.push('');
      lines.push('Available Sizes:');
      lines.push(sortSizes(av.availableSizes).join(' / '));
    }
    if (av.availableColors.length) {
      lines.push('');
      lines.push('Available Colors:');
      lines.push(av.availableColors.join(' / '));
    }
  }

  lines.push('');
  lines.push(product.url);

  const image = pickImage(product, opts.color);
  return [{ text: lines.join('\n'), mediaUrl: image, mediaType: image ? 'image' : undefined, caption: lines.join('\n') }];
}

export function formatPrice(product: ProductFull): BotReply[] {
  const price = Number(product.price);
  const compare = product.comparePrice ? Number(product.comparePrice) : null;
  const av = getAvailability(product);
  const lines = [product.name.trim(), ''];
  if (compare && compare > price) {
    lines.push(`Price: ${bdt(price)} (regular ${bdt(compare)})`);
    lines.push(`Apni save korchen ${bdt(compare - price)}.`);
  } else {
    lines.push(`Price: ${bdt(price)}`);
  }
  if (!av.inStock) lines.push('', 'Tobe ei product ekhon stock out.');
  lines.push('', product.url);
  const image = pickImage(product);
  return [{ text: lines.join('\n'), mediaUrl: image, mediaType: image ? 'image' : undefined, caption: lines.join('\n') }];
}

export function formatSizes(product: ProductFull): BotReply[] {
  const av = getAvailability(product);
  if (!av.sizes.length) return [{ text: `${product.name.trim()} — ei product-e alada size variant nei. Details: ${product.url}` }];
  const lines = [product.name.trim(), ''];
  if (av.availableSizes.length) {
    lines.push('Available Sizes:');
    lines.push(sortSizes(av.availableSizes).join(' / '));
    const out = av.sizes.filter((s) => !av.availableSizes.includes(s));
    if (out.length) lines.push('', `Ekhon stock nei: ${sortSizes(out).join(' / ')}`);
  } else {
    lines.push('Ekhon shob size stock out. Restock hole janiye dibo.');
  }
  lines.push('', 'Size confusion thakle apnar height ar weight bolun — ami suggest kore dibo.');
  return [{ text: lines.join('\n') }];
}

export function formatColors(product: ProductFull): BotReply[] {
  const av = getAvailability(product);
  if (!av.colors.length) {
    return [{ text: `${product.name.trim()} — ei product-ti single color-e ache. Chobi ar details: ${product.url}` }];
  }
  const lines = [product.name.trim(), '', 'Available Colors:', (av.availableColors.length ? av.availableColors : av.colors).join(' / ')];
  const out = av.colors.filter((c) => !av.availableColors.includes(c));
  if (out.length) lines.push('', `Stock nei: ${out.join(' / ')}`);
  lines.push('', product.url);
  return [{ text: lines.join('\n') }];
}

export function formatStockCheck(product: ProductFull, sizes: string[], color?: string | null): BotReply[] {
  const av = getAvailability(product);
  if (!sizes.length) {
    return [{ text: av.inStock ? `${product.name.trim()} ekhon available ache.\n\nAvailable sizes: ${sortSizes(av.availableSizes).join(' / ') || 'N/A'}\n\n${product.url}` : `${product.name.trim()} ekhon stock out. Restock hole janabo.` }];
  }
  const results = sizes.map((s) => ({ size: s, available: isSizeAvailable(product, s, color) }));
  const yes = results.filter((r) => r.available).map((r) => r.size);
  const no = results.filter((r) => !r.available).map((r) => r.size);
  const lines = [product.name.trim(), ''];
  if (yes.length) lines.push(`${sortSizes(yes).join(', ')} size available ache.`);
  if (no.length) lines.push(`${sortSizes(no).join(', ')} size ekhon available nei.`);
  if (av.availableSizes.length) lines.push('', `Available sizes: ${sortSizes(av.availableSizes).join(' / ')}`);
  lines.push('', product.url);
  return [{ text: lines.join('\n') }];
}

/** Product-specific size chart. Falls back to a configured generic chart only if one exists. */
export async function formatSizeChart(product: ProductFull): Promise<BotReply[]> {
  const chart = product.sizeChart;
  if (chart?.imageUrl) {
    const caption = `${product.name.trim()} — Size Chart\n\nAvailable sizes: ${sortSizes(getAvailability(product).availableSizes).join(' / ') || 'N/A'}\n\nMeasurement inch-e deya. Confusion thakle apnar height/weight bolun, ami size suggest kore dibo.`;
    return [{ mediaUrl: chart.imageUrl, mediaType: 'image', caption, text: caption }];
  }
  if (chart?.guideText) {
    return [{ text: `${product.name.trim()} — Size Guide\n\n${chart.guideText}` }];
  }
  const generic = await prisma.sizeChart.findFirst({ where: { isGeneric: true, imageUrl: { not: null } } });
  if (generic?.imageUrl) {
    const caption = `Ei product-er nijossho size chart nei, tai amader general size chart pathalam.\n\n${product.name.trim()} available sizes: ${sortSizes(getAvailability(product).availableSizes).join(' / ') || 'N/A'}`;
    return [{ mediaUrl: generic.imageUrl, mediaType: 'image', caption, text: caption }];
  }
  const av = getAvailability(product);
  return [
    {
      text: `${product.name.trim()}-er size chart image ekhon amar kache nei. Available sizes: ${sortSizes(av.availableSizes).join(' / ') || 'N/A'}.\n\nApnar height ar weight bollе ami sothik size suggest kore dite parbo.`,
    },
  ];
}

export function formatSizeRecommendation(product: ProductFull, measurements: BodyMeasurements, color?: string | null): BotReply[] {
  const rec = recommendSize({
    product: { name: product.name, stock: product.stock, inStock: product.inStock, variants: product.variants },
    measurements,
    color,
  });
  const text = `${product.name.trim()}\n\n${formatRecommendation(rec, product.name.trim())}`;
  return [{ text }];
}

export function formatDelivery(s: BotSettings): BotReply[] {
  return [
    {
      text: [
        'Delivery Charge:',
        `Dhaka-r moddhe: ${bdt(s.deliveryInsideDhaka)}`,
        `Dhaka-r baire: ${bdt(s.deliveryOutsideDhaka)}`,
        '',
        `${bdt(s.freeDeliveryOver)} er beshi order-e delivery free.`,
        '',
        'Delivery time: Dhaka 24-48 ghonta, outside Dhaka 48-72 ghonta.',
        `Return: ${s.returnPolicy}.`,
      ].join('\n'),
    },
  ];
}

export function formatPayment(s: BotSettings): BotReply[] {
  return [
    {
      text: [`Payment methods: ${s.paymentMethods}.`, '', 'Cash on Delivery-te product hate peye taka dite parben.', 'Advance lage na (custom/bulk order chara).'].join('\n'),
    },
  ];
}

export function formatOrderStatus(order: {
  orderNumber: string;
  status: string;
  trackingCode: string | null;
  trackingUrl: string | null;
  courier: string | null;
  total: unknown;
  items: { name: string; size: string | null; color: string | null; quantity: number }[];
  placedAt: Date;
}): BotReply[] {
  const statusBn: Record<string, string> = {
    PENDING: 'Confirm howar opekkhay',
    CONFIRMED: 'Confirm hoyeche',
    PROCESSING: 'Pack kora hocche',
    SHIPPED: 'Courier-e diye deya hoyeche',
    DELIVERED: 'Delivered',
    CANCELLED: 'Cancel kora hoyeche',
    RETURNED: 'Return hoyeche',
  };
  const lines = [
    `Order #${order.orderNumber}`,
    '',
    `Status: ${statusBn[order.status] ?? order.status}`,
    `Total: ${bdt(String(order.total))}`,
    '',
    'Items:',
    ...order.items.map((i) => `• ${i.name}${i.size ? ` (Size ${i.size})` : ''}${i.color ? ` - ${i.color}` : ''} x${i.quantity}`),
  ];
  if (order.courier) lines.push('', `Courier: ${order.courier}`);
  if (order.trackingCode) lines.push(`Tracking: ${order.trackingCode}`);
  if (order.trackingUrl) lines.push(order.trackingUrl);
  return [{ text: lines.join('\n') }];
}

export function formatProductList(products: { name: string; price: unknown; url: string }[], heading: string): BotReply[] {
  const lines = [heading, ''];
  products.slice(0, 5).forEach((p, i) => lines.push(`${i + 1}. ${p.name.trim()} — ${bdt(String(p.price))}`));
  lines.push('', 'Kon ta dekhte chan? Nam ba number likhe pathan.');
  return [{ text: lines.join('\n') }];
}
