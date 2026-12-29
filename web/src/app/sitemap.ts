import type { MetadataRoute } from "next";
import { APP_URL, SITE_URL } from "@/lib/urls";

/** The public pages: the landing, the docs, the legal pages and the app's front door. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/`, changeFrequency: "weekly", priority: 1 },
    { url: APP_URL, changeFrequency: "daily", priority: 0.8 },
    { url: `${SITE_URL}/docs`, changeFrequency: "weekly", priority: 0.6 },
    { url: `${SITE_URL}/terms`, changeFrequency: "monthly", priority: 0.3 },
    { url: `${SITE_URL}/privacy`, changeFrequency: "monthly", priority: 0.3 },
  ];
}
