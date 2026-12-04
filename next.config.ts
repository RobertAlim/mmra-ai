import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pg", "@electric-sql/pglite", "nodemailer", "pdfkit"],
  experimental: { serverActions: { bodySizeLimit: "5mb" } },
  poweredByHeader: false,
};

export default nextConfig;
