import type { ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

export function ChipGroup({ className, ...props }: ComponentPropsWithoutRef<"div">) {
  return <div role="group" className={cn(
    "flex max-w-full flex-nowrap gap-1 overflow-x-auto whitespace-nowrap scrollbar-hide",
    "[&>*]:shrink-0 [&>:focus-visible]:ring-inset [&>:focus-visible]:ring-offset-0",
    className,
  )} {...props} />;
}
