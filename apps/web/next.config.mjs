/**
 * RelayGrid web console (Phase G3). Next.js App Router.
 *
 * `@relaygrid/domain` / `@relaygrid/contracts` are consumed as compiled
 * workspace packages (their `dist` is built by `pnpm -r build` before this app,
 * via the turbo `^build` dependency), so no `transpilePackages` is needed.
 */
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The console is a private, authenticated BFF; never advertise the framework.
  poweredByHeader: false,
  eslint: {
    // Linting is run once at the workspace root (`pnpm lint`), not per-app.
    ignoreDuringBuilds: true,
  },
  typescript: {
    // Type-checking is a separate `pnpm typecheck` step in CI.
    ignoreBuildErrors: false,
  },
};

export default nextConfig;
