import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LegalPage } from "@/components/legal/LegalPage";
import { publishedLegalText } from "@/lib/legal/documents";

export const metadata: Metadata = { title: "KVKK Aydınlatma Metni" };

/** Published only when docs/legal's front matter says `status: final` (plan A4-04); a draft is a 404. */
export default function Page() {
  const text = publishedLegalText("kvkk");
  if (!text) notFound();
  return <LegalPage text={text} lang="tr" />;
}
