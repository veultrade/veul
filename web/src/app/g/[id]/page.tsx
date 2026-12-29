import type { Metadata } from "next";
import { headers } from "next/headers";
import { GiftClaim } from "@/components/send/GiftClaim";
import { geoCheck } from "@/lib/server/geo";
import { readLink } from "@/lib/server/send";
import { SITE_URL } from "@/lib/urls";

type Props = { params: Promise<{ id: string }> };

/** A gift link: veul.trade/g/<id>#<claim key>. The page never sees the fragment; the browser reads it. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const link = await readLink((await params).id).catch(() => null);
  const title = link ? `${link.fromName ?? "Someone"} sent you ${link.symbol}` : "A stock gift";
  const description = "Open the link, sign in with email or Google, and the stock is yours. No app, no gas.";
  // The image itself comes from opengraph-image.tsx next to this page.
  return {
    metadataBase: new URL(SITE_URL),
    title: `${title} · Veul`,
    description,
    robots: { index: false, follow: false },
    openGraph: { title, description, siteName: "Veul", type: "website" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function GiftPage({ params }: Props) {
  const { id } = await params;
  const incoming = await headers();
  const [link, geo] = await Promise.all([
    readLink(id).catch(() => null),
    geoCheck(incoming.get("cf-ipcountry"), incoming.get("x-veul-geo-test")),
  ]);
  return <GiftClaim initial={link} blocked={geo.blocked} />;
}
