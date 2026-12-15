import type { NextConfig } from "next";
import path from "node:path";

const apiProxyTarget = (process.env.API_PROXY_TARGET || "http://localhost:4000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${apiProxyTarget}/api/:path*` },
      { source: "/admin/:path*", destination: `${apiProxyTarget}/admin/:path*` },
    ];
  },
};

export default nextConfig;
