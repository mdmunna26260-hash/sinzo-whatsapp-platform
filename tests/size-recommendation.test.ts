import { describe, expect, it } from 'vitest';
import { recommendSize, parseHeight, parseWeight, estimateWaistInch, formatRecommendation } from '@/lib/products/size-recommendation';

const v = (size: string, stock: number) => ({ size, color: '', stock });
const product = (variants: { size: string; color: string; stock: number }[]) => ({
  name: 'TEST PANT', stock: variants.reduce((s, x) => s + x.stock, 0), inStock: variants.some(x => x.stock > 0), variants,
});

describe('measurement parsing', () => {
  it("parses 5'9 style heights", () => {
    expect(Math.round(parseHeight("amar height 5'9")!)).toBe(175);
    expect(Math.round(parseHeight('5 feet 9 inch')!)).toBe(175);
    expect(parseHeight('175cm')).toBe(175);
    expect(Math.round(parseHeight('height 5.9')!)).toBe(175);
  });
  it('parses weights', () => {
    expect(parseWeight('70kg')).toBe(70);
    expect(parseWeight('weight 70')).toBe(70);
    expect(parseWeight('ojon 65 kilo')).toBe(65);
  });
  it('returns null when absent', () => {
    expect(parseHeight('price koto')).toBeNull();
    expect(parseWeight('price koto')).toBeNull();
  });
});

describe('size recommendation engine', () => {
  it('recommends an available numeric size', () => {
    const r = recommendSize({ product: product([v('30', 5), v('32', 5), v('34', 5)]), measurements: { heightCm: 175, weightKg: 70 } });
    expect(r.status).toBe('RECOMMENDED');
    expect(r.availableSizes).toContain(r.recommendedSize!);
  });

  it('NEVER recommends an out-of-stock size', () => {
    const r = recommendSize({ product: product([v('30', 4), v('32', 0), v('34', 6)]), measurements: { heightCm: 175, weightKg: 70 } });
    expect(r.recommendedSize).not.toBe('32');
    expect(r.availableSizes).toEqual(['30', '34']);
    expect(r.recommendedSize && r.availableSizes.includes(r.recommendedSize)).toBe(true);
    expect(r.status).toBe('RECOMMENDED_ALTERNATIVE');
    expect(r.idealSize).toBe('32');
  });

  it('produces the exact required wording when ideal size is unavailable', () => {
    const r = recommendSize({ product: product([v('30', 4), v('32', 0), v('34', 6)]), measurements: { heightCm: 175, weightKg: 70 } });
    const text = formatRecommendation(r, 'TEST PANT');
    expect(text).toContain('32 suitable hote pare');
    expect(text).toContain('currently available nei');
    expect(text).toContain('30, 34');
  });

  it('never invents a size when everything is out of stock', () => {
    const r = recommendSize({ product: product([v('30', 0), v('32', 0)]), measurements: { heightCm: 175, weightKg: 70 } });
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.recommendedSize).toBeNull();
  });

  it('asks for info when measurements are missing', () => {
    const r = recommendSize({ product: product([v('30', 3)]), measurements: {} });
    expect(r.status).toBe('NEED_INFO');
    expect(r.recommendedSize).toBeNull();
  });

  it('uses letter sizes for letter-sized products and respects stock', () => {
    const r = recommendSize({ product: product([v('S', 2), v('M', 0), v('L', 4), v('XL', 3)]), measurements: { heightCm: 172, weightKg: 62 } });
    expect(['S', 'L', 'XL']).toContain(r.recommendedSize);
    expect(r.recommendedSize).not.toBe('M');
  });

  it('prefers waist input over estimation', () => {
    const r = recommendSize({ product: product([v('30', 2), v('32', 2), v('34', 2)]), measurements: { waistInch: 34 } });
    expect(r.recommendedSize).toBe('34');
    expect(r.confidence).toBe('high');
  });

  it('waist estimate grows with BMI', () => {
    expect(estimateWaistInch(175, 60)).toBeLessThan(estimateWaistInch(175, 85));
  });

  it('handles products with no size variants', () => {
    const r = recommendSize({ product: product([]), measurements: { heightCm: 175, weightKg: 70 } });
    expect(r.status).toBe('NO_SIZES');
  });
});
