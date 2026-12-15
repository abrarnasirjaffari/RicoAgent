/** @type {import('next').NextConfig} */
const isDesktopSidecar = process.env.RICO_DESKTOP_BUILD === "1";

const nextConfig = {
  ...(isDesktopSidecar ? { output: "standalone" } : {}),
  experimental: {
    serverComponentsExternalPackages: ["better-sqlite3", "postgres", "playwright"],
  },
};

export default nextConfig;
