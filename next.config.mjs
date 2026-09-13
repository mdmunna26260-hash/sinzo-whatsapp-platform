/** @type {import('next').NextConfig} */

// Allow the dashboard to be embedded only where explicitly permitted.
// Production defaults to same-origin only; set FRAME_ANCESTORS to override
// (e.g. a hosted preview proxy) — never needed for a normal VPS deploy.
const frameAncestors = process.env.FRAME_ANCESTORS ?? (process.env.NODE_ENV === 'production' ? "'self'" : '*');

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: `frame-ancestors ${frameAncestors};` },
];

const nextConfig = {
  // Self-contained build for the Windows/VPS package (`STANDALONE=1 npm run build`).
  // Left off by default: Vercel provides its own server wrapper.
  ...(process.env.STANDALONE ? { output: 'standalone' } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  // Baileys + prisma must stay on the Node runtime, never bundled for edge.
  serverExternalPackages: ['@whiskeysockets/baileys', '@prisma/client', 'pino', 'xlsx'],
  experimental: { serverActions: { bodySizeLimit: '25mb' } },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  async rewrites() {
    // Conventional probe path for load balancers and uptime monitors.
    return [{ source: '/health', destination: '/api/health' }];
  },
};
export default nextConfig;
