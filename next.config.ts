import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/", destination: "/blaze-print.html" },
        { source: "/s/:shopSlug", destination: "/blaze-print.html?shop=:shopSlug" },
        { source: "/shop/dashboard", destination: "/blaze-print.html?view=shop" },
        { source: "/control-center", destination: "/blaze-print.html?view=master" },
        { source: "/signup", destination: "/blaze-print.html?view=signup" },
        {
          source: "/:shopSlug((?!api|_next|s$|shop$|control-center$|signup$|.*\\..*).*)",
          destination: "/blaze-print.html?shop=:shopSlug",
        },
      ],
    };
  },
};

export default nextConfig;
