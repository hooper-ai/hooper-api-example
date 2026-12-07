import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Video goes from the browser straight to storage, never through this
  // server, so no body-size limit is needed here. Route handlers only ever
  // carry JSON.
  reactStrictMode: true,
};

export default nextConfig;
