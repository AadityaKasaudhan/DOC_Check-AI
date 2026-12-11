import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_ORIGIN ?? 'http://localhost:5000'}/api/:path*` }];
  },
};

export default nextConfig;
