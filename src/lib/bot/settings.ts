import { prisma } from '../prisma';

export interface BotSettings {
  botEnabled: boolean;
  autoReplyEnabled: boolean;
  messageDelayMs: number;
  businessHoursEnabled: boolean;
  businessHoursStart: string; // "10:00"
  businessHoursEnd: string; // "22:00"
  timezone: string;
  awayMessage: string;
  deliveryInsideDhaka: number;
  deliveryOutsideDhaka: number;
  freeDeliveryOver: number;
  paymentMethods: string;
  returnPolicy: string;
  storeUrl: string;
  aiEnabled: boolean;
  aiReplyEnabled: boolean;
  handoverKeywordsExtra: string;
  maxOutboundPerMinute: number;
}

export const DEFAULT_SETTINGS: BotSettings = {
  botEnabled: true,
  autoReplyEnabled: true,
  messageDelayMs: 900,
  businessHoursEnabled: false,
  businessHoursStart: '10:00',
  businessHoursEnd: '22:00',
  timezone: 'Asia/Dhaka',
  awayMessage:
    'Ekhon amader business hour shesh. Apnar message peyechi — amra business hour-e (10:00 AM - 10:00 PM) reply dibo. Ins Allah.',
  deliveryInsideDhaka: 70,
  deliveryOutsideDhaka: 130,
  freeDeliveryOver: 4000,
  paymentMethods: 'Cash on Delivery, bKash, Nagad',
  returnPolicy: '7-day easy return',
  storeUrl: 'https://sinzooffcial.com',
  aiEnabled: false,
  aiReplyEnabled: false,
  handoverKeywordsExtra: '',
  maxOutboundPerMinute: 15,
};

const CACHE_TTL_MS = 30_000;
let cache: { data: BotSettings; at: number } | null = null;

export async function getSettings(force = false): Promise<BotSettings> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
  const rows = await prisma.botSetting.findMany();
  const data = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.key in data) {
      (data as Record<string, unknown>)[row.key] = (row.value as { v: unknown }).v ?? row.value;
    }
  }
  cache = { data, at: Date.now() };
  return data;
}

export async function updateSettings(patch: Partial<BotSettings>) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    await prisma.botSetting.upsert({
      where: { key },
      create: { key, value: { v: value } as object },
      update: { value: { v: value } as object },
    });
  }
  cache = null;
  return getSettings(true);
}

/** Is "now" inside configured business hours (in the store timezone)? */
export function isWithinBusinessHours(s: BotSettings, now = new Date()): boolean {
  if (!s.businessHoursEnabled) return true;
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: s.timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  const [h, m] = fmt.format(now).split(':').map(Number);
  const cur = h * 60 + m;
  const [sh, sm] = s.businessHoursStart.split(':').map(Number);
  const [eh, em] = s.businessHoursEnd.split(':').map(Number);
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  return start <= end ? cur >= start && cur <= end : cur >= start || cur <= end;
}
