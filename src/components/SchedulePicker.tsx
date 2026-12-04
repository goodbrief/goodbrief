/**
 * Shared SchedulePicker component — used by crawlers, feed recaps, and digest recaps.
 *
 * Supported modes (controlled by `supportedFrequencies` prop):
 *  - "hourly"        Every hour
 *  - "daily"         Daily at HH:00 in the install zone
 *  - "every_x_days"  Every N days from a reference date at HH:00
 *  - "weekly"        Weekly on a chosen day at HH:00
 *  - "monthly"       Monthly: day-of-month OR relative-weekday, every N months
 *
 * The value type `ScheduleConfig` is the serialisable shape stored in DB.
 */

import { scheduleTimeZoneLabel } from "@/lib/scheduleTimeZone";
import { useState } from "react";
import { CalendarIcon } from "lucide-react";
import { format } from "date-fns";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type FrequencyType = "hourly" | "daily" | "every_x_days" | "weekly" | "monthly";
export type MonthlyType = "day_of_month" | "relative_weekday";

export interface ScheduleConfig {
  frequency: FrequencyType;
  hour: number;               // 0-23 in the install zone (ignored for hourly)
  day_of_week?: number;       // 0=Sun…6=Sat (weekly)
  every_x_days?: number;      // every_x_days
  reference_date?: string;    // ISO date string, every_x_days
  monthly_type?: MonthlyType;
  day_of_month?: number;      // 1-31
  week_ordinal?: number;      // 1,2,3,4,-1
  monthly_day_of_week?: number; // 0-6
  month_interval?: number;    // 1-12
}

const ALL_FREQUENCIES: { value: FrequencyType; label: string }[] = [
  { value: "hourly", label: "Every hour" },
  { value: "daily", label: "Daily" },
  { value: "every_x_days", label: "Every X days" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

const DAYS_OF_WEEK = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
];

const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const HOURS = Array.from({ length: 24 }, (_, i) => ({
  value: i,
  label: `${String(i).padStart(2, "0")}:00`,
}));

const MONTH_DAY_OPTIONS = Array.from({ length: 31 }, (_, i) => ({
  value: i + 1,
  label: ordinal(i + 1),
}));

const WEEK_ORDINALS = [
  { value: 1, label: "First" },
  { value: 2, label: "Second" },
  { value: 3, label: "Third" },
  { value: 4, label: "Fourth" },
  { value: -1, label: "Last" },
];

const MONTH_INTERVAL_OPTIONS = [
  { value: 1, label: "Every month" },
  { value: 2, label: "Every 2nd month" },
  { value: 3, label: "Every 3rd month" },
  { value: 4, label: "Every 4th month" },
  { value: 5, label: "Every 5th month" },
  { value: 6, label: "Every 6th month" },
  { value: 12, label: "Every year" },
];

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** Format a ScheduleConfig into a human-readable string */
export function formatScheduleConfig(cfg: ScheduleConfig): string {
  const hourStr = `${String(cfg.hour ?? 8).padStart(2, "0")}:00`;

  switch (cfg.frequency) {
    case "hourly":
      return "Every hour";
    case "daily":
      return `Daily at ${hourStr}`;
    case "every_x_days": {
      const x = cfg.every_x_days ?? 3;
      const refStr = cfg.reference_date
        ? new Date(cfg.reference_date + "T00:00:00").toLocaleDateString("en-CH", { day: "numeric", month: "short", year: "numeric" })
        : "";
      return `Every ${x} day${x !== 1 ? "s" : ""}${refStr ? ` (from ${refStr})` : ""} at ${hourStr}`;
    }
    case "weekly": {
      const dow = cfg.day_of_week ?? 1;
      return `Weekly on ${DAYS_LONG[dow]} at ${hourStr}`;
    }
    case "monthly": {
      const mi = cfg.month_interval ?? 1;
      const recurrence = mi === 1 ? "Monthly" : mi === 12 ? "Annually" : `Every ${mi} months`;
      const monthlyType = cfg.monthly_type ?? "day_of_month";
      if (monthlyType === "relative_weekday") {
        const ord = WEEK_ORDINALS.find(w => w.value === (cfg.week_ordinal ?? 1))?.label?.toLowerCase() ?? "first";
        const wd = DAYS_LONG[cfg.monthly_day_of_week ?? 6];
        return `${recurrence}, ${ord} ${wd} at ${hourStr}`;
      }
      return `${recurrence}, ${ordinal(cfg.day_of_month ?? 1)} at ${hourStr}`;
    }
    default:
      return `Daily at ${hourStr}`;
  }
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  frequency: "daily",
  hour: 8,
  day_of_week: 1,
  every_x_days: 3,
  reference_date: new Date().toISOString().split("T")[0],
  monthly_type: "day_of_month",
  day_of_month: 1,
  week_ordinal: 1,
  monthly_day_of_week: 6,
  month_interval: 1,
};

interface Props {
  value: ScheduleConfig;
  onChange: (cfg: ScheduleConfig) => void;
  /** Which frequency options to show. Defaults to all. */
  supportedFrequencies?: FrequencyType[];
  /** compact=true renders a smaller, inline version without the section box */
  compact?: boolean;
}

export default function SchedulePicker({ value, onChange, supportedFrequencies, compact = false }: Props) {
  const [calendarOpen, setCalendarOpen] = useState(false);

  const allowed = supportedFrequencies ?? ALL_FREQUENCIES.map(f => f.value);
  const frequencies = ALL_FREQUENCIES.filter(f => allowed.includes(f.value));

  const set = (patch: Partial<ScheduleConfig>) => onChange({ ...value, ...patch });

  const selectClass = cn(
    "w-full text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-transparent focus:ring-primary appearance-none cursor-pointer text-foreground",
    compact && "text-xs py-1.5"
  );

  const labelClass = cn(
    "text-xs font-semibold uppercase tracking-wider text-muted-foreground block mb-1.5",
    compact && "text-[10px] mb-1"
  );

  return (
    <div className={cn("space-y-3", compact && "space-y-2")}>
      {/* Frequency selector */}
      <div>
        <label className={labelClass}>Frequency</label>
        <select
          value={value.frequency}
          onChange={(e) => set({ frequency: e.target.value as FrequencyType })}
          className={selectClass}
        >
          {frequencies.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>

      {/* ── Every X days ── */}
      {value.frequency === "every_x_days" && (
        <div className={cn("space-y-2.5 p-3 bg-background/60 rounded-xl border border-border/60", compact && "p-2 space-y-2")}>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground w-14 flex-shrink-0">Every</span>
            <input
              type="number"
              min={1}
              max={365}
              value={value.every_x_days ?? 3}
              onChange={(e) => set({ every_x_days: Math.max(1, Math.min(365, Number(e.target.value))) })}
              className="w-20 text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-border focus:ring-primary text-center"
            />
            <span className="text-xs text-muted-foreground">days</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground w-14 flex-shrink-0">Starting</span>
            <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-2 text-sm bg-secondary rounded-lg px-3 py-2 outline-none ring-1 ring-border hover:ring-primary transition-colors"
                >
                  <CalendarIcon className="w-3.5 h-3.5 text-muted-foreground" />
                  {value.reference_date
                    ? format(new Date(value.reference_date + "T00:00:00"), "d MMM yyyy")
                    : "Pick a date"}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0 z-[9999]" align="start">
                <Calendar
                  mode="single"
                  selected={value.reference_date ? new Date(value.reference_date + "T00:00:00") : undefined}
                  onSelect={(d) => {
                    if (d) {
                      set({ reference_date: d.toISOString().split("T")[0] });
                      setCalendarOpen(false);
                    }
                  }}
                  className={cn("p-3 pointer-events-auto")}
                />
              </PopoverContent>
            </Popover>
          </div>
          <p className="text-[10px] text-muted-foreground leading-relaxed">
            Runs every {value.every_x_days ?? 3} day{(value.every_x_days ?? 3) !== 1 ? "s" : ""} from the reference date.
          </p>
        </div>
      )}

      {/* ── Weekly: day of week ── */}
      {value.frequency === "weekly" && (
        <div>
          <label className={labelClass}>Day of week</label>
          <select
            value={value.day_of_week ?? 1}
            onChange={(e) => set({ day_of_week: Number(e.target.value) })}
            className={selectClass}
          >
            {DAYS_OF_WEEK.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </div>
      )}

      {/* ── Monthly options ── */}
      {value.frequency === "monthly" && (
        <div className={cn("space-y-2.5 p-3 bg-background/60 rounded-xl border border-border/60", compact && "p-2 space-y-2")}>
          {/* Recurrence interval */}
          <div>
            <label className={labelClass}>Recurrence</label>
            <select
              value={value.month_interval ?? 1}
              onChange={(e) => set({ month_interval: Number(e.target.value) })}
              className={selectClass}
            >
              {MONTH_INTERVAL_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>

          {/* Day type toggle */}
          <div>
            <label className={labelClass}>Day type</label>
            <div className="flex rounded-lg overflow-hidden border border-border">
              {(["day_of_month", "relative_weekday"] as MonthlyType[]).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => set({ monthly_type: type })}
                  className={cn(
                    "flex-1 text-xs py-1.5 transition-colors",
                    (value.monthly_type ?? "day_of_month") === type
                      ? "bg-primary text-primary-foreground font-medium"
                      : "bg-background text-muted-foreground hover:text-foreground"
                  )}
                >
                  {type === "day_of_month" ? "Day of month" : "Weekday position"}
                </button>
              ))}
            </div>
          </div>

          {/* Day of month */}
          {(value.monthly_type ?? "day_of_month") === "day_of_month" && (
            <div>
              <label className={labelClass}>Day</label>
              <select
                value={value.day_of_month ?? 1}
                onChange={(e) => set({ day_of_month: Number(e.target.value) })}
                className={selectClass}
              >
                {MONTH_DAY_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </div>
          )}

          {/* Relative weekday */}
          {value.monthly_type === "relative_weekday" && (
            <div className="flex gap-2">
              <select
                value={value.week_ordinal ?? 1}
                onChange={(e) => set({ week_ordinal: Number(e.target.value) })}
                className={selectClass}
              >
                {WEEK_ORDINALS.map((w) => (
                  <option key={w.value} value={w.value}>{w.label}</option>
                ))}
              </select>
              <select
                value={value.monthly_day_of_week ?? 6}
                onChange={(e) => set({ monthly_day_of_week: Number(e.target.value) })}
                className={selectClass}
              >
                {DAYS_OF_WEEK.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* ── Hour picker (all except hourly) ── */}
      {value.frequency !== "hourly" && (
        <div>
          <label className={labelClass}>Time ({scheduleTimeZoneLabel})</label>
          <select
            value={value.hour ?? 8}
            onChange={(e) => set({ hour: Number(e.target.value) })}
            className={selectClass}
          >
            {HOURS.map((h) => (
              <option key={h.value} value={h.value}>{h.label}</option>
            ))}
          </select>
        </div>
      )}

      {/* Summary line */}
      <p className="text-[10px] text-muted-foreground">
        {formatScheduleConfig(value)}
      </p>
    </div>
  );
}
