import type { NextConfig } from "next";
// Story imports use a Route Handler behind proxy, not a Server Action.
const nextConfig: NextConfig = {
  experimental: { proxyClientMaxBodySize: "25mb" },
  images: { unoptimized: true },
};
export default nextConfig;
