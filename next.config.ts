import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async rewrites() {
    // Run before static files so even legacy public/uploads files require authentication.
    return {
      beforeFiles: [
        { source: "/uploads/:path*", destination: "/api/uploads/:path*" },
      ],
    };
  },
};

export default nextConfig;
