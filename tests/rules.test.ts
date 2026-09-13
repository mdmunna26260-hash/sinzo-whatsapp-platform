import { describe, it, expect } from 'vitest';
import { compileAudience, compileRules, describeRules, PRESET_AUDIENCES, type RuleNode } from '../src/lib/marketing/rules';

/** The safety floor must survive every rule shape (spec §14). */
function floorOf(w: any) {
  return (w.AND as any[]) ?? [];
}

describe('audience rule compiler', () => {
  it('always ANDs the safety floor, even with no rules', () => {
    const w = compileAudience(null);
    expect(floorOf(w)).toEqual(expect.arrayContaining([{ status: 'ACTIVE' }, { optedOut: false }]));
  });

  it('cannot be tricked into including opted-out customers', () => {
    // A NOT wrapping an opt-out condition must not cancel the floor.
    const sneaky: RuleNode = { op: 'NOT', children: [{ field: 'marketing_consent', value: true }] };
    const w = compileAudience(sneaky);
    expect(floorOf(w)).toEqual(expect.arrayContaining([{ optedOut: false }]));
  });

  it('keeps the floor but allows transactional sends to skip opt-out', () => {
    const w = compileAudience(null, { excludeOptedOut: false });
    const floor = floorOf(w);
    expect(floor).toEqual(expect.arrayContaining([{ status: 'ACTIVE' }]));
    expect(floor).not.toEqual(expect.arrayContaining([{ optedOut: false }]));
  });

  it('compiles AND / OR / NOT into the matching Prisma shape', () => {
    const rules: RuleNode = {
      op: 'AND',
      children: [
        { op: 'OR', children: [{ field: 'category', values: ['POLO'] }, { field: 'category', values: ['SHIRT'] }] },
        { op: 'NOT', children: [{ field: 'never_ordered' }] },
      ],
    };
    const c = compileRules(rules) as any;
    expect(c.AND).toHaveLength(2);
    expect(c.AND[0].OR).toHaveLength(2);
    expect(c.AND[1].NOT).toBeDefined();
  });

  it('only counts completed orders as purchases', () => {
    const c = compileRules({ field: 'category', values: ['POLO'] }) as any;
    expect(c.purchases.some.completed).toBe(true);
  });

  it('treats numeric values as product ids and text as titles', () => {
    const c = compileRules({ field: 'product', values: ['12', 'Baggy'] }) as any;
    const or = c.purchases.some.OR;
    expect(or).toEqual(expect.arrayContaining([{ productExternalId: { in: ['12'] } }]));
    expect(or).toEqual(expect.arrayContaining([{ productTitle: { contains: 'Baggy', mode: 'insensitive' } }]));
  });

  it('distinguishes recency directions', () => {
    const within = compileRules({ field: 'last_order_within', days: 30 }) as any;
    expect(within.lastOrderAt.gte).toBeInstanceOf(Date);
    const before = compileRules({ field: 'last_order_before', days: 90 }) as any;
    // must exclude customers who never ordered at all
    expect(before.AND[0]).toEqual({ lastOrderAt: { not: null } });
  });

  it('never_ordered means "no completed purchase", not totalOrders=0', () => {
    const c = compileRules({ field: 'never_ordered' }) as any;
    expect(c.purchases.none).toEqual({ completed: true });
  });

  it('ignores empty value lists instead of matching everyone', () => {
    expect(compileRules({ field: 'category', values: [] })).toBeNull();
    expect(compileRules({ field: 'size', values: [] })).toBeNull();
  });

  it('describes rules in readable text', () => {
    expect(describeRules({ field: 'ordered' })).toBe('has completed an order');
    expect(describeRules({ op: 'OR', children: [{ field: 'ordered' }, { field: 'never_ordered' }] }))
      .toBe('(has completed an order OR never ordered)');
  });

  it('every preset compiles', () => {
    for (const p of PRESET_AUDIENCES) {
      expect(compileAudience(p.rules), p.name).toBeTruthy();
    }
  });
});
