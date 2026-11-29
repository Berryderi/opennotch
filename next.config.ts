import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  output: "standalone",
  // Long-polls and media must not be buffered by gzip in production.
  compress: false,
  // A native addon (the friendly voice, src/lib/desk/kokoro.ts): loaded from node_modules at run time, not bundled.
  serverExternalPackages: ["sherpa-onnx-node"],
};

export default nextConfig;
