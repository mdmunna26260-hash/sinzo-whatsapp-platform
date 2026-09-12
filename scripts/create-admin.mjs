/**
 * Create or reset the first dashboard user.
 *   npm run seed:admin -- --email you@sinzo.com --password 'strong pass' --name 'Owner'
 * Falls back to ADMIN_EMAIL / ADMIN_PASSWORD env vars.
 */
import { config } from 'dotenv';
config();

const args = process.argv.slice(2);
const arg = (flag) => {
  const i = args.indexOf(`--${flag}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const email = (arg('email') ?? process.env.ADMIN_EMAIL ?? 'admin@sinzo.local').toLowerCase().trim();
const password = arg('password') ?? process.env.ADMIN_PASSWORD ?? 'sinzo-admin-2026';
const name = arg('name') ?? process.env.ADMIN_NAME ?? 'SINZO Admin';
const role = (arg('role') ?? 'OWNER').toUpperCase();

if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const { prisma } = await import('../src/lib/prisma.ts');
const { hashPassword } = await import('../src/lib/crypto.ts');

const user = await prisma.user.upsert({
  where: { email },
  create: { email, name, role, passwordHash: hashPassword(password) },
  update: { name, role, passwordHash: hashPassword(password), isActive: true },
});

console.log(`\n  Dashboard user ready\n  ------------------------------------`);
console.log(`  email:    ${user.email}`);
console.log(`  password: ${password}`);
console.log(`  role:     ${user.role}\n`);
await prisma.$disconnect();
