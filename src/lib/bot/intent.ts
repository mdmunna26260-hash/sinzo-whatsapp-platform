import { bnDigits } from '../products/size-recommendation';

export type Intent =
  | 'GREETING'
  | 'PRICE'
  | 'PRODUCT'
  | 'SIZE'
  | 'SIZE_CHART'
  | 'SIZE_RECOMMEND'
  | 'COLOR'
  | 'STOCK'
  | 'DELIVERY'
  | 'PAYMENT'
  | 'ORDER'
  | 'TRACKING'
  | 'HUMAN'
  | 'OPT_OUT'
  | 'THANKS'
  | 'UNKNOWN';

export interface IntentResult {
  intent: Intent;
  score: number; // 0..1 confidence
  matched: string[];
  entities: {
    sizes: string[];
    color: string | null;
    heightCm: number | null;
    weightKg: number | null;
    orderNumber: string | null;
    phone: string | null;
  };
}

/**
 * Deterministic multilingual matcher. Bangla script, Banglish transliteration
 * and English all map to the same intent set. Runs before any AI call so the
 * bot works with zero external dependencies.
 */
const PATTERNS: { intent: Intent; weight: number; patterns: RegExp[] }[] = [
  {
    intent: 'OPT_OUT',
    weight: 1.0,
    patterns: [
      /\bstop\b/i,
      /\bunsubscribe\b/i,
      /\bopt\s*out\b/i,
      /বন্ধ\s*কর/i,
      /আর\s*(মেসেজ|ম্যাসেজ|message)\s*(দিবেন|দিয়েন|পাঠাবেন)?\s*না/i,
      /\bmessage\s*(dio|diyen|diben)\s*na\b/i,
      /\bband\s*kor(un|o)?\b/i,
    ],
  },
  {
    intent: 'HUMAN',
    weight: 0.98,
    patterns: [
      /\bagent\b/i,
      /\bhuman\b/i,
      /\bmanush(er)?\b/i,
      /মানুষ/,
      /\bcustomer\s*(care|support|service)\b/i,
      /\breal\s*person\b/i,
      /(agent|admin|manush)er?\s*(sathe|sate|songe)\s*(kotha|kotha\s*bol)/i,
      /কথা\s*বল(ব|তে)/,
      /\bcall\s*(me|koren|korun|den)\b/i,
      /\bbot\s*na\b/i,
    ],
  },
  {
    intent: 'SIZE_CHART',
    weight: 0.97,
    patterns: [
      /size\s*chart/i,
      /সাইজ\s*চার্ট/,
      /\bchart\s*(den|dao|den na|pathan|send)/i,
      /measurement\s*(chart|den|dao)/i,
      /\bmap\s*chart\b/i,
    ],
  },
  {
    intent: 'SIZE_RECOMMEND',
    weight: 0.95,
    patterns: [
      /(height|uchchota|উচ্চতা|lomba)\D{0,10}\d/i,
      /(weight|ojon|ozon|ওজন)\D{0,10}\d/i,
      /\d\s*(?:'|’|ft|feet|foot|fut)\s*\d?/i,
      /\d{2,3}\s*(kg|kilo|কেজি)/i,
      /(amar|ami)\s*(kon|ki|which)?\s*size/i,
      /amar\s*size\s*(konta|ki|koto)/i,
      /আমার\s*সাইজ/,
      /which\s*size\s*(should|will|fit)/i,
      /size\s*(suggest|recommend|bolen|bolun)/i,
    ],
  },
  {
    intent: 'TRACKING',
    weight: 0.93,
    patterns: [
      /\btrack(ing)?\b/i,
      /order\s*(koi|kothay|status|update)/i,
      /amar\s*order\s*(koi|kothay|ki\s*holo)/i,
      /আমার\s*অর্ডার\s*(কই|কোথায়)/,
      /parcel\s*(koi|kothay|status)/i,
      /kobe\s*(pabo|delivery\s*hobe|ashbe)/i,
      /কবে\s*পাব/,
    ],
  },
  {
    intent: 'ORDER',
    weight: 0.9,
    patterns: [
      /\border\s*(korte|korbo|kori|nibo|dibo|place)/i,
      /অর্ডার\s*(করব|করতে|দিব)/,
      /\bconfirm\s*kor/i,
      /\bnibo\b/i,
      /\bkinbo\b/i,
      /\bkinte\s*chai\b/i,
      /\bbuy\b/i,
      /\bcod\b/i,
      /cash\s*on\s*delivery/i,
    ],
  },
  {
    // Outranks PRICE: "delivery charge koto" is a delivery question, not a product price question.
    intent: 'DELIVERY',
    weight: 0.94,
    patterns: [
      /delivery\s*(charge|fee|cost|koto|kemon|time|kotodin)/i,
      /ডেলিভারি\s*(চার্জ|খরচ|কত)/,
      /\bshipping\b/i,
      /(dhaka|dhakay|ঢাকা)\s*(r\s*)?(bahire|baire|outside|moddhe|vitore)?\s*(delivery|charge)?/i,
      /outside\s*dhaka/i,
      /courier/i,
      /kotodin\s*(lagbe|lage)/i,
      /koto\s*din\s*e\s*(pabo|ashbe)/i,
    ],
  },
  {
    intent: 'PAYMENT',
    weight: 0.88,
    patterns: [
      /\bpayment\b/i,
      /\bbkash\b/i, /\bবিকাশ\b/, /\bnagad\b/i, /\bনগদ\b/,
      /\brocket\b/i,
      /advance\s*(lagbe|dite|payment)/i,
      /\bpay\s*(korbo|korte|how)/i,
      /টাকা\s*কিভাবে/,
    ],
  },
  {
    intent: 'STOCK',
    weight: 0.86,
    patterns: [
      /\bstock\b/i, /স্টক/,
      /\bavailable\b/i, /\bavailability\b/i,
      /\bache\s*(ki)?\b/i, /\base\s*(ki)?\b/i, /\bachhe\b/i,
      /আছে\s*(কি)?/,
      /\bin\s*stock\b/i,
      /\bpawa\s*jabe\b/i,
    ],
  },
  {
    intent: 'PRICE',
    weight: 0.92,
    patterns: [
      /\bprice\b/i, /\bdam\b/i, /\bdaam\b/i,
      /দাম/, /মূল্য/,
      /koto\s*(taka|tk)?\b/i,
      /কত\s*(টাকা)?/,
      /how\s*much/i,
      /\brate\b/i,
      /\bcost\b/i,
      /\btk\b/i, /\btaka\b/i,
    ],
  },
  {
    intent: 'COLOR',
    weight: 0.85,
    patterns: [
      /\bcolou?rs?\b/i,
      /কালার/, /রং/,
      /ki\s*ki\s*(color|rong)/i,
      /kon\s*kon\s*(color|rong)/i,
      /other\s*colou?r/i,
      /\brong\b/i,
    ],
  },
  {
    intent: 'SIZE',
    weight: 0.8,
    patterns: [
      /\bsizes?\b/i,
      /সাইজ/,
      /ki\s*ki\s*size/i,
      /kon\s*kon\s*size/i,
      /size\s*(ki|koto|ache|available)/i,
      /\bwaist\b/i, /\bkomor\b/i,
    ],
  },
  {
    intent: 'PRODUCT',
    weight: 0.7,
    patterns: [
      /\b(pant|pants|jeans|jean|denim|trouser|baggy|straight|stright|wide\s*leg)\b/i,
      /\b(shirt|t-?shirt|tshirt|tee|polo|jacket)\b/i,
      /প্যান্ট|শার্ট|টিশার্ট|পোলো|জ্যাকেট/,
      /\b(product|item)\b/i,
      /\bei\s*(ta|ti|product)\b/i,
      /\bnew\s*(drop|collection|arrival)/i,
      /\bcollection\b/i,
      /\bdekhan\b/i, /\bdekhao\b/i,
    ],
  },
  {
    intent: 'GREETING',
    weight: 0.75,
    patterns: [
      /^\s*(hi|hello|hey|hlw|assalamu?\s*alaikum|salam|slm)\b/i,
      /আসসালামু|সালাম|হ্যালো/,
      /^\s*vai\s*$/i, /^\s*bhai\s*$/i,
      /good\s*(morning|afternoon|evening)/i,
    ],
  },
  {
    intent: 'THANKS',
    weight: 0.7,
    patterns: [/\bthanks?\b/i, /\bthank\s*you\b/i, /ধন্যবাদ/, /\bdhonnobad\b/i, /\bok\s*(vai|bhai)?\s*$/i, /\backcha\b/i],
  },
];

const COLOR_WORDS: Record<string, string[]> = {
  black: ['black', 'kalo', 'কালো'],
  white: ['white', 'shada', 'sada', 'সাদা'],
  blue: ['blue', 'nil', 'neel', 'নীল'],
  'ice blue': ['ice blue', 'acid ice blue'],
  grey: ['grey', 'gray', 'ash', 'ছাই'],
  beige: ['beige', 'cream'],
  red: ['red', 'lal', 'লাল'],
  green: ['green', 'sobuj', 'সবুজ', 'teal'],
  brown: ['brown', 'badami'],
};

function extractEntities(text: string): IntentResult['entities'] {
  const t = bnDigits(text.toLowerCase());

  const sizes = new Set<string>();
  for (const m of t.matchAll(/\b(2[4-9]|3\d|4[0-6])\b/g)) {
    const n = Number(m[1]);
    // Avoid swallowing height/weight figures as waist sizes.
    const around = t.slice(Math.max(0, m.index! - 12), m.index! + 14);
    if (/kg|kilo|কেজি|weight|ojon|height|feet|ft|'/.test(around)) continue;
    if (n >= 24 && n <= 46) sizes.add(m[1]);
  }
  for (const m of t.matchAll(/\b(xxxl|xxl|xl|l|m|s)\b(?!\w)/g)) {
    const v = m[1].toUpperCase();
    // Single letters only count when clearly a size mention.
    if (v.length === 1 && !/size|saiz|সাইজ/.test(t)) continue;
    sizes.add(v);
  }

  let color: string | null = null;
  for (const [canonical, words] of Object.entries(COLOR_WORDS)) {
    if (words.some((w) => new RegExp(`(^|\\s)${w}(\\s|$|er|ta|র|ের)`).test(t))) {
      color = canonical;
      break;
    }
  }

  let heightCm: number | null = null;
  const ft = /(\d)\s*(?:'|’|ft|feet|foot|fut)\s*(\d{1,2})?/.exec(t);
  if (ft) {
    const f = Number(ft[1]);
    const i = ft[2] ? Number(ft[2]) : 0;
    if (f >= 4 && f <= 7 && i < 12) heightCm = Math.round((f * 30.48 + i * 2.54) * 10) / 10;
  }
  const cm = /(\d{3})\s*cm/.exec(t);
  if (!heightCm && cm && Number(cm[1]) >= 120 && Number(cm[1]) <= 220) heightCm = Number(cm[1]);
  const looseH = /(?:height|uchchota|উচ্চতা)\D{0,6}(\d)[.\s](\d{1,2})/.exec(t);
  if (!heightCm && looseH) {
    const f = Number(looseH[1]);
    const i = Number(looseH[2]);
    if (f >= 4 && f <= 7 && i < 12) heightCm = Math.round((f * 30.48 + i * 2.54) * 10) / 10;
  }

  let weightKg: number | null = null;
  const kg = /(\d{2,3})\s*(?:kg|kilo|kej|কেজি)/.exec(t);
  if (kg && Number(kg[1]) >= 30 && Number(kg[1]) <= 200) weightKg = Number(kg[1]);
  const wLabel = /(?:weight|ojon|ozon|ওজন)\D{0,6}(\d{2,3})/.exec(t);
  if (!weightKg && wLabel && Number(wLabel[1]) >= 30 && Number(wLabel[1]) <= 200) weightKg = Number(wLabel[1]);

  const orderMatch = /\b(?:order|ord)?\s*#?\s*(SZ[-_]?\d{4,}|\d{6,})\b/i.exec(text);
  const phoneMatch = /\b(?:\+?88)?0?1[3-9]\d{8}\b/.exec(t.replace(/[\s-]/g, ''));

  return {
    sizes: [...sizes],
    color,
    heightCm,
    weightKg,
    orderNumber: orderMatch ? orderMatch[1].toUpperCase() : null,
    phone: phoneMatch ? phoneMatch[0] : null,
  };
}

export function detectIntent(text: string): IntentResult {
  const clean = (text ?? '').trim();
  const entities = extractEntities(clean);
  if (!clean) return { intent: 'UNKNOWN', score: 0, matched: [], entities };

  const scores = new Map<Intent, { score: number; matched: string[] }>();
  for (const group of PATTERNS) {
    for (const re of group.patterns) {
      if (re.test(clean)) {
        const prev = scores.get(group.intent) ?? { score: 0, matched: [] };
        // Multiple hits for one intent reinforce it with diminishing returns.
        const next = Math.min(1, prev.score === 0 ? group.weight : prev.score + 0.05);
        scores.set(group.intent, { score: next, matched: [...prev.matched, re.source.slice(0, 40)] });
      }
    }
  }

  // Height/weight present => this is a size recommendation regardless of other hits.
  if (entities.heightCm && entities.weightKg) {
    scores.set('SIZE_RECOMMEND', { score: 0.98, matched: ['height+weight'] });
  }
  // A bare size number like "34?" after product context is a stock check.
  if (!scores.size && entities.sizes.length) {
    scores.set('STOCK', { score: 0.72, matched: ['bare size'] });
  }
  // Very short "price?"-style messages.
  if (!scores.size && clean.length <= 3) {
    scores.set('UNKNOWN', { score: 0, matched: [] });
  }

  if (!scores.size) return { intent: 'UNKNOWN', score: 0, matched: [], entities };

  const ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score);
  const [intent, info] = ranked[0];
  return { intent, score: info.score, matched: info.matched, entities };
}

export const LOW_CONFIDENCE = 0.6;
