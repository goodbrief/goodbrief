import { Tags } from "lucide-react";
import { adapters } from "./registered";

export const newsletters = adapters.flatMap(a => a.newsletter ? [a.newsletter] : []);
export const legacyRecaps = adapters.flatMap(a => a.legacyRecap ? [a.legacyRecap] : []);
export const legacyRecapFor = (id: string) => legacyRecaps.find(r => r.id === id);
export const defaultTickers = adapters.flatMap(a => a.tickers ?? []);

export const newsletterFor = (subtype?: string) => newsletters.find(n => n.subtype === subtype);
export const newsletterSuffix = newsletters.map(n => ", " + n.nav.label.toLowerCase()).join("");

export const sourceSections = [
  { subtype: "classifieds", nav: { key: "classifieds", label: "Classifieds", emoji: "🏷️" }, Icon: Tags,
    emptyText: "No classifieds sources yet." },
  ...newsletters.filter(section => section.subtype !== "classifieds"),
];
