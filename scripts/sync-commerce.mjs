#!/usr/bin/env node
/** Project SINZO ecommerce customers + orders into the CRM (read-only source). */
import { config } from 'dotenv';
config();
const { syncCommerceData } = await import('../src/lib/commerce/sync.ts');
const { commerceHealth } = await import('../src/lib/commerce/gateway.ts');

const health = await commerceHealth();
if (!health.ok) {
  console.error('Commerce DB unreachable:', health.error);
  process.exit(1);
}
console.log('Source:', JSON.stringify(health.counts));
const res = await syncCommerceData();
console.log(JSON.stringify(res, null, 2));
process.exit(res.errors.length ? 1 : 0);
