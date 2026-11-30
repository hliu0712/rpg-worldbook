import type { Metadata } from "next";
import GuideContent from "./content";

export const metadata: Metadata = { title: "Memento · Guide" };

export default function GuidePage() {
  return <GuideContent />;
}
