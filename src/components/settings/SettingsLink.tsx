import { Link, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import { settingsDestination, type SettingsPanel } from "@/lib/settingsNavigation";

export default function SettingsLink({ panel, sub, hash, kind, children, className = "text-primary underline", onClick, current }: {
  panel: SettingsPanel; sub?: string; hash?: string; kind?: string; children: ReactNode; className?: string; onClick?: () => void; current?: boolean;
}) {
  const { search } = useLocation();
  return <Link onClick={onClick} to={settingsDestination(search, panel, sub, hash, kind)} aria-current={current ? "page" : undefined} className={className}>{children}</Link>;
}
