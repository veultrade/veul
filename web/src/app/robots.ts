import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/urls";

/** Public at launch (L6): everything but the API and gift links, which are personal (and noindex on their own). */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/g/"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
