import { Tags } from "lucide-react";
import type { Feed } from "@/types/rss";
import { adapters } from "./registered";

export const newsletters = adapters.flatMap(a => a.newsletter ? [a.newsletter] : []);
export const legacyRecaps = adapters.flatMap(a => a.legacyRecap ? [a.legacyRecap] : []);
export const legacyRecapFor = (id: string) => legacyRecaps.find(r => r.id === id);
export const defaultTickers = adapters.flatMap(a => a.tickers ?? []);

export const newsletterFor = (subtype?: string) => newsletters.find(n => n.subtype === subtype);
export const newsletterSuffix = newsletters.map(n => ", " + n.nav.label.toLowerCase()).join("");

const isClassifiedsSubtype = (subtype?: string) => subtype === "classifieds" || subtype === "homegate";
export const isClassifiedsFeed = (feed: Feed) =>
  (feed.feedType === "newsletter" || feed.feedType === "crawler") && isClassifiedsSubtype(feed.feedSubtype);

const classifiedsSection = {
  subtype: "classifieds", nav: { key: "classifieds", label: "Classifieds", emoji: "🏷️" }, Icon: Tags,
  emptyText: "No classifieds sources yet.",
};

export const sourceSections = [
  classifiedsSection,
  ...newsletters.filter(section => !isClassifiedsSubtype(section.subtype) && section.nav.key !== "classifieds"),
];

export function sourceSectionFor(feed: Feed) {
  if (isClassifiedsFeed(feed)) return classifiedsSection;
  if (feed.feedType !== "newsletter") return;
  return sourceSections.find(section => section.subtype === feed.feedSubtype);
}
