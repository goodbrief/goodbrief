import { createContext, useContext } from "react";
import { scheduleTimeZone } from "@/lib/scheduleTimeZone";

export interface ReaderTimeZone {
  zone: string;
  // Leave previously browser-local timestamps alone until the reader opts in.
  displayZone?: string;
  // While loading, omit an implicit story zone so the server resolves the owner's default.
  draftZone?: string;
  onSave: (zone: string | null) => void;
}

export const ReaderTimeZoneContext = createContext<ReaderTimeZone>({
  zone: scheduleTimeZone, draftZone: scheduleTimeZone, onSave: () => {},
});
export const useReaderTimeZone = () => useContext(ReaderTimeZoneContext);
