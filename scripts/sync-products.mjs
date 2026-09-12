import { config } from 'dotenv';
config();
const { syncProducts } = await import('../src/lib/products/sync.ts');
const trigger = process.argv[2] === 'schedule' ? 'schedule' : 'manual';
const r = await syncProducts(trigger);
console.log(JSON.stringify(r, null, 2));
process.exit(r.status === 'FAILED' ? 1 : 0);
