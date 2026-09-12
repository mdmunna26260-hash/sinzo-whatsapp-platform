import { getAvailability, sortSizes } from './service';

export interface BodyMeasurements {
  heightCm?: number | null;
  weightKg?: number | null;
  waistInch?: number | null;
  chestInch?: number | null;
}

export interface SizeRecommendation {
  status: 'RECOMMENDED' | 'RECOMMENDED_ALTERNATIVE' | 'UNAVAILABLE' | 'NEED_INFO' | 'NO_SIZES';
  idealSize: string | null;
  recommendedSize: string | null;
  availableSizes: string[];
  allSizes: string[];
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  measurements: BodyMeasurements;
}

/* ── Parsing ─────────────────────────────────────────────── */

/** Parse height from Banglish/English: 5'9, 5 feet 9, 5.9, 175cm, ৫'৯ */
export function parseHeight(text: string): number | null {
  const t = bnDigits(text.toLowerCase());

  const cm = /(\d{2,3})\s*(?:cm|centimeter|centimetre)/.exec(t);
  if (cm) {
    const v = Number(cm[1]);
    if (v >= 120 && v <= 220) return v;
  }

  // 5'9", 5 ' 9, 5ft9in, 5 feet 9 inch, 5 fut 9
  const ft = /(\d)\s*(?:'|’|ft|feet|foot|fut|phut)\s*(\d{1,2})?\s*(?:"|''|”|in|inch|inchi)?/.exec(t);
  if (ft) {
    const feet = Number(ft[1]);
    const inches = ft[2] ? Number(ft[2]) : 0;
    if (feet >= 4 && feet <= 7 && inches < 12) return Math.round((feet * 30.48 + inches * 2.54) * 10) / 10;
  }

  // "height 5.9" / "height 5 9"
  const loose = /(?:height|uchchota|উচ্চতা|lomba)\D{0,6}(\d)[.\s](\d{1,2})/.exec(t);
  if (loose) {
    const feet = Number(loose[1]);
    const inches = Number(loose[2]);
    if (feet >= 4 && feet <= 7 && inches < 12) return Math.round((feet * 30.48 + inches * 2.54) * 10) / 10;
  }

  const bareCm = /(?:height|uchchota|উচ্চতা)\D{0,6}(1[2-9]\d|2[0-2]\d)\b/.exec(t);
  if (bareCm) return Number(bareCm[1]);

  return null;
}

/** Parse weight: 70kg, 70 kilo, weight 70, ওজন ৭০ */
export function parseWeight(text: string): number | null {
  const t = bnDigits(text.toLowerCase());
  const kg = /(\d{2,3})(?:\.\d)?\s*(?:kg|kgs|kilo|kilogram|kej|কেজি)/.exec(t);
  if (kg) {
    const v = Number(kg[1]);
    if (v >= 30 && v <= 200) return v;
  }
  const labelled = /(?:weight|ojon|ozon|ওজন)\D{0,6}(\d{2,3})/.exec(t);
  if (labelled) {
    const v = Number(labelled[1]);
    if (v >= 30 && v <= 200) return v;
  }
  return null;
}

export function parseWaist(text: string): number | null {
  const t = bnDigits(text.toLowerCase());
  const m = /(?:waist|komor|কোমর)\D{0,6}(\d{2})/.exec(t);
  if (m) {
    const v = Number(m[1]);
    if (v >= 24 && v <= 50) return v;
  }
  return null;
}

const BN = '০১২৩৪৫৬৭৮৯';
export function bnDigits(s: string): string {
  return s.replace(/[০-৯]/g, (d) => String(BN.indexOf(d)));
}

export function parseMeasurements(text: string): BodyMeasurements {
  return { heightCm: parseHeight(text), weightKg: parseWeight(text), waistInch: parseWaist(text), chestInch: null };
}

/* ── Sizing model ─────────────────────────────────────────── */

/**
 * Waist (inch) estimate from height+weight, tuned for South Asian male builds.
 * BMI-driven with a height correction; deliberately conservative.
 */
export function estimateWaistInch(heightCm: number, weightKg: number): number {
  const heightM = heightCm / 100;
  const bmi = weightKg / (heightM * heightM);
  // Anchor: BMI 22 at 170cm ≈ 31in waist.
  let waist = 31 + (bmi - 22) * 1.15 + (heightCm - 170) * 0.06;
  return Math.round(Math.max(26, Math.min(46, waist)) * 10) / 10;
}

/** Letter size from height+weight for tops. */
export function estimateLetterSize(heightCm: number, weightKg: number): string {
  const heightM = heightCm / 100;
  const bmi = weightKg / (heightM * heightM);
  if (bmi < 18.5) return heightCm > 178 ? 'M' : 'S';
  if (bmi < 22.5) return heightCm > 180 ? 'L' : 'M';
  if (bmi < 26) return heightCm > 180 ? 'XL' : 'L';
  if (bmi < 30) return 'XL';
  if (bmi < 34) return 'XXL';
  return 'XXXL';
}

const LETTER_ORDER = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];

function isNumericSizing(sizes: string[]): boolean {
  return sizes.length > 0 && sizes.every((s) => !Number.isNaN(Number(s)));
}

/** Nearest available size to the ideal, preferring to size up for numeric waists. */
function nearestAvailable(ideal: string, available: string[]): string | null {
  if (!available.length) return null;
  if (available.includes(ideal)) return ideal;

  const idealNum = Number(ideal);
  if (!Number.isNaN(idealNum)) {
    const nums = available.map(Number).filter((n) => !Number.isNaN(n));
    if (!nums.length) return null;
    // Prefer the closest; on a tie prefer the larger (a slightly loose waist beats a tight one).
    let best = nums[0];
    let bestDist = Math.abs(nums[0] - idealNum);
    for (const n of nums) {
      const d = Math.abs(n - idealNum);
      if (d < bestDist || (d === bestDist && n > best)) {
        best = n;
        bestDist = d;
      }
    }
    return String(best);
  }

  const idx = LETTER_ORDER.indexOf(ideal.toUpperCase());
  if (idx === -1) return null;
  const avail = available
    .map((s) => ({ s, i: LETTER_ORDER.indexOf(s.toUpperCase()) }))
    .filter((x) => x.i !== -1);
  if (!avail.length) return null;
  avail.sort((a, b) => Math.abs(a.i - idx) - Math.abs(b.i - idx) || b.i - a.i);
  return avail[0].s;
}

export interface RecommendInput {
  product: {
    name: string;
    stock: number;
    inStock: boolean;
    variants: { size: string; color: string; stock: number }[];
  };
  measurements: BodyMeasurements;
  color?: string | null;
}

/**
 * Core rule: the engine may only ever return a size that exists AND is in stock
 * for this specific product. Generic clothing rules never override the catalog.
 */
export function recommendSize(input: RecommendInput): SizeRecommendation {
  const { product, measurements, color } = input;
  const variants = color
    ? product.variants.filter((v) => v.color.toLowerCase().includes(color.toLowerCase()))
    : product.variants;
  const scoped = variants.length ? variants : product.variants;

  const avail = getAvailability({ stock: product.stock, inStock: product.inStock, variants: scoped });
  const allSizes = avail.sizes;
  const availableSizes = avail.availableSizes;

  const base: Omit<SizeRecommendation, 'status' | 'idealSize' | 'recommendedSize' | 'confidence' | 'reason'> = {
    availableSizes,
    allSizes,
    measurements,
  };

  if (!allSizes.length) {
    return { ...base, status: 'NO_SIZES', idealSize: null, recommendedSize: null, confidence: 'low', reason: 'Product has no size variants.' };
  }

  const { heightCm, weightKg, waistInch } = measurements;
  const numeric = isNumericSizing(allSizes);

  let ideal: string | null = null;
  let confidence: SizeRecommendation['confidence'] = 'medium';

  if (numeric) {
    if (waistInch) {
      ideal = String(Math.round(waistInch));
      confidence = 'high';
    } else if (heightCm && weightKg) {
      ideal = String(Math.round(estimateWaistInch(heightCm, weightKg)));
      confidence = 'medium';
    }
  } else if (heightCm && weightKg) {
    ideal = estimateLetterSize(heightCm, weightKg);
    confidence = 'medium';
  }

  if (!ideal) {
    return {
      ...base,
      status: 'NEED_INFO',
      idealSize: null,
      recommendedSize: null,
      confidence: 'low',
      reason: numeric ? 'Need waist size, or height and weight.' : 'Need height and weight.',
    };
  }

  if (!availableSizes.length) {
    return { ...base, status: 'UNAVAILABLE', idealSize: ideal, recommendedSize: null, confidence, reason: 'All sizes are currently out of stock for this product.' };
  }

  // Ideal exists and is in stock.
  if (availableSizes.includes(ideal)) {
    return { ...base, status: 'RECOMMENDED', idealSize: ideal, recommendedSize: ideal, confidence, reason: 'Ideal size is available.' };
  }

  // Ideal is not purchasable — offer the closest that genuinely is.
  const alt = nearestAvailable(ideal, availableSizes);
  if (alt) {
    const idealNum = Number(ideal);
    const altNum = Number(alt);
    const far = !Number.isNaN(idealNum) && !Number.isNaN(altNum) && Math.abs(idealNum - altNum) > 2;
    return {
      ...base,
      status: 'RECOMMENDED_ALTERNATIVE',
      idealSize: ideal,
      recommendedSize: alt,
      confidence: far ? 'low' : confidence,
      reason: `Ideal size ${ideal} is not available; closest available is ${alt}.`,
    };
  }

  return { ...base, status: 'UNAVAILABLE', idealSize: ideal, recommendedSize: null, confidence, reason: 'No comparable size available.' };
}

/** Bangla/Banglish customer-facing wording for a recommendation. */
export function formatRecommendation(rec: SizeRecommendation, productName: string): string {
  const list = (s: string[]) => sortSizes(s).join(', ');
  switch (rec.status) {
    case 'RECOMMENDED':
      return `Apnar height/weight onujayi ${rec.recommendedSize} size suitable hote pare. Ei product-e ${rec.recommendedSize} available ache.\n\nAvailable sizes: ${list(rec.availableSizes)}`;
    case 'RECOMMENDED_ALTERNATIVE':
      return `Apnar jonno ${rec.idealSize} suitable hote pare, kintu ei product-e ${rec.idealSize} currently available nei.\n\nAvailable sizes: ${list(rec.availableSizes)}\n\nEr moddhe ${rec.recommendedSize} apnar jonno sob theke kachakachi hobe.`;
    case 'UNAVAILABLE':
      return `Apnar jonno ${rec.idealSize} suitable hote pare, kintu ${productName}-e ekhon kono size-e stock nei. Restock hole apnake জানিয়ে dibo.`;
    case 'NEED_INFO':
      return `Size suggest korte apnar height ar weight ta bolun (example: height 5'9, weight 70kg).\n\nEi product-e available sizes: ${list(rec.availableSizes)}`;
    case 'NO_SIZES':
    default:
      return `Ei product-er size information ekhon pawa jacche na. Ektu por abar try korun othoba amader team apnake help korbe.`;
  }
}
