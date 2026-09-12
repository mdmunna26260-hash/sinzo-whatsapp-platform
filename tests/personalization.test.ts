import { describe, expect, it } from 'vitest';
import { renderTemplate, extractVariables } from '@/lib/marketing/campaigns';

describe('campaign personalization', () => {
  it('replaces known variables', () => {
    const out = renderTemplate('Hi {{name}}, {{product_name}} is {{price}}', { name: 'Rahim', product_name: 'BAGGY', price: '৳999' });
    expect(out).toBe('Hi Rahim, BAGGY is ৳999');
  });
  it('never emits "undefined" for missing values', () => {
    const out = renderTemplate('Hi {{name}}, check {{product_name}}', {});
    expect(out).not.toContain('undefined');
    expect(out).not.toContain('{{');
    expect(out).toContain('ভাই/আপু');
  });
  it('handles null names safely', () => {
    expect(renderTemplate('Hi {{name}}!', { name: null })).toBe('Hi ভাই/আপু!');
  });
  it('collapses blank lines from empty variables', () => {
    const out = renderTemplate('New drop\n{{discount}}\n\nShop now', { discount: '' });
    expect(out).not.toMatch(/\n\n\n/);
  });
  it('extracts variable names', () => {
    expect(extractVariables('{{name}} {{price}} {{ name }}')).toEqual(['name', 'price']);
  });
});
