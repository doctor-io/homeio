import { createRequire } from "module";

const require = createRequire(import.meta.url);
const pkg = require("./package.json");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // WebAuthn certificate verification loads a reflection polyfill at runtime.
  // Preserve the package's Node loading order instead of bundling its internals.
  serverExternalPackages: ["@simplewebauthn/server"],
  experimental: {
    proxyClientMaxBodySize: "10gb",
    serverActions: {
      bodySizeLimit: "10gb",
    },
  },
  typescript: {
    // `npm run build` runs `npm run typecheck` right after `next build`: tsc 7
    // (native) over the project, tests excluded as tsconfig.json says. Next's own checker
    // would load the `typescript` package, which is the TypeScript 6
    // compatibility build kept for ESLint, so it is skipped here.
    ignoreBuildErrors: true,
  },
  // "standalone" is set via NEXT_OUTPUT env var during Docker builds only
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" } : {}),
  images: {
    unoptimized: true,
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version,
  },
  async headers() {
    return [
      {
        // Homeio controls the whole machine (shutdown, disk format, app
        // install), so the dashboard must never be embedded in another site:
        // without this a hidden iframe could clickjack an admin into acting.
        // Set at the app so the tunnel, a bare nginx and the Docker image all
        // carry it. The CSP is the rule below.
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // The dashboard uses no camera or microphone; deny them so a future
          // XSS cannot either. Geolocation stays allowed for Homeio's own
          // pages, which use it for the weather in the top bar.
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(self)",
          },
          // Honoured only over HTTPS (the Cloudflare tunnel), ignored on a
          // plain-HTTP LAN address, so it is safe to send everywhere.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ],
      },
      {
        // `frame-ancestors 'none'` is the only CSP directive here — a full
        // script/style policy would need per-response nonces and risks breaking
        // the app, while framing protection costs nothing.
        // Next keeps this value over one a route sets, so the routes that write
        // their own policy are left out: they must send a whole one.
        source: "/((?!api/v1/files/asset|api/v1/store/assets/|api/public/share/).*)",
        headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
      },
      {
        // The PDF viewer frames a file from this same server; DENY above made
        // that frame empty. Same origin only: another site still cannot frame
        // anything here. Later rules override earlier ones for the same key.
        source: "/api/v1/files/asset",
        headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      {
        // Wallpapers ship with the release and never change under a given
        // name, but public/ is served with max-age=0, so every switch
        // re-downloaded ~365 KB — twice, since the accent-colour sampler
        // fetches the image again. Over a tunnel that is seconds of a click
        // doing nothing.
        source: "/images/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
