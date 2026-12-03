import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Shared spacing and scrolling for every settings section, in-page or standalone. */
export default function SettingsSectionBody({ className, ...props }: ComponentProps<"div">) {
  return <div {...props} className={cn("min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6", className)} />;
}
