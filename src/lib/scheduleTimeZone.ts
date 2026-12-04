import { DEFAULT_SCHEDULE_TIME_ZONE } from "../../api/src/lib/scheduleTimeZone";

// Vite validates and embeds the installation's zone before emitting the reader.
export const scheduleTimeZone = import.meta.env.VITE_SCHEDULE_TIME_ZONE || DEFAULT_SCHEDULE_TIME_ZONE;
export const zoneLabel = (zone: string) => zone === DEFAULT_SCHEDULE_TIME_ZONE ? "Zurich" : zone;
export const scheduleTimeZoneLabel = zoneLabel(scheduleTimeZone);
