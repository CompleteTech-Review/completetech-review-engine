import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const monorepoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  outputFileTracingRoot: monorepoRoot,
  typescript: { tsconfigPath: 'tsconfig.build.json' },
  transpilePackages: ['@ctr/core'],
};

export default nextConfig;
