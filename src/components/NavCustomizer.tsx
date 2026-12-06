import { sourceSections } from "@/adapters/registry";
import { Modal } from "@/components/ui/modal";
import SettingsSectionBody from "./settings/SettingsSectionBody";
import SettingsSectionHeader from "./settings/SettingsSectionHeader";
import { useSettingsSurface } from "./settings/SettingsSurface";
import { useState, useRef, useEffect } from "react";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { GripVertical, Eye, EyeOff, X, RotateCcw } from "lucide-react";
import { Switch } from "@/components/ui/switch";

export interface NavSection {
  key: string;
  label: string;
  emoji: string;
  alwaysVisible?: boolean; // cannot be hidden (e.g. core sections)
}

export const ALL_NAV_SECTIONS: NavSection[] = [
  { key: "markets",     label: "Markets",     emoji: "📈" },
  { key: "stories",     label: "Stories",     emoji: "📖" },
  { key: "bookmarks",   label: "Bookmarks",   emoji: "🔖" },
  { key: "feeds",       label: "Feeds",       emoji: "📡" },
  { key: "newsletters", label: "Newsletters", emoji: "✉️" },
  ...sourceSections.map(n => n.nav),
  { key: "youtube",     label: "YouTube",     emoji: "▶️" },
  { key: "podcasts",    label: "Podcasts",    emoji: "🎙️" },
  { key: "agent_news", label: "Agent News", emoji: "🤖" },
  { key: "publications", label: "Publications", emoji: "📚" },
  { key: "x",           label: "X",           emoji: "𝕏" },
  { key: "crawlers",    label: "Crawlers",    emoji: "🕷️" },
  { key: "predictions", label: "Predictions", emoji: "📊" },
  { key: "notes",       label: "Notes",       emoji: "📝" },
];

export const DEFAULT_ORDER = ALL_NAV_SECTIONS.map(s => s.key);

interface Props {
  open: boolean;
  onClose: () => void;
  onBack?: () => void;
  order: string[];       // current ordered section keys
  hidden: string[];      // currently hidden section keys
  onChange: (order: string[], hidden: string[]) => void | Promise<void>;
}

export default function NavCustomizer({ open, onClose, onBack, order, hidden, onChange }: Props) {
  const surface = useSettingsSurface();
  // Build full ordered list, appending any sections not yet in order
  const buildList = () => {
    const ordered = order.filter(k => ALL_NAV_SECTIONS.some(s => s.key === k));
    const missing = ALL_NAV_SECTIONS.map(s => s.key).filter(k => !ordered.includes(k));
    return [...ordered, ...missing];
  };

  const [localOrder, setLocalOrder] = useState<string[]>(buildList);
  const [localHidden, setLocalHidden] = useState<string[]>([...hidden]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const dragSrc = useRef<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  useEscapeKey(onClose, open && surface.embedded);

  // Preferences can arrive after the page opens. Re-sync when the saved
  // snapshot changes rather than saving a stale default order.
  useEffect(() => {
    if (!open) return;
    setLocalOrder(buildList());
    setLocalHidden([...hidden]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order.join("|"), hidden.join("|")]);

  if (!open) return null;

  const getSection = (key: string) => ALL_NAV_SECTIONS.find(s => s.key === key)!;

  const toggleHidden = (key: string) => {
    if (saving) return;
    setLocalHidden(prev =>
      prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
    );
  };

  const onDragStart = (i: number) => { dragSrc.current = i; };
  const onDragEnter = (i: number) => { setDragOver(i); };
  const onDragEnd = () => {
    if (!saving && dragSrc.current !== null && dragOver !== null && dragSrc.current !== dragOver) {
      const next = [...localOrder];
      const [item] = next.splice(dragSrc.current, 1);
      next.splice(dragOver, 0, item);
      setLocalOrder(next);
    }
    dragSrc.current = null;
    setDragOver(null);
  };

  const reset = () => {
    setLocalOrder(DEFAULT_ORDER);
    setLocalHidden([]);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true); setSaveError("");
    try { await onChange(localOrder, localHidden); onClose(); }
    catch (error) { setSaveError(error instanceof Error ? error.message : "Could not save navigation. Try again."); }
    finally { setSaving(false); }
  };

  return (
    <Modal label="Navigation" onClose={onClose} enabled={!surface.embedded}><div className={surface.outer}>
      <div className={surface.inner("bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-sm flex flex-col safe-bottom shadow-xl max-h-[85vh]")}>
        {/* Header */}
        <SettingsSectionHeader title="Navigation" onBack={onBack} onClose={onClose} />

        <p className="text-xs text-muted-foreground px-5 pt-3 pb-1 flex-shrink-0">
          Drag to reorder. Toggle eye icon to show or hide a section.
        </p>

        {/* Section list */}
        <SettingsSectionBody className="space-y-1">
          {localOrder.map((key, i) => {
            const section = getSection(key);
            if (!section) return null;
            const isHidden = localHidden.includes(key);
            const isDragTarget = dragOver === i;
            return (
              <div
                key={key}
                draggable
                onDragStart={() => onDragStart(i)}
                onDragEnter={() => onDragEnter(i)}
                onDragEnd={onDragEnd}
                onDragOver={e => e.preventDefault()}
                className={`flex items-center gap-3 px-3 py-2.5 border-b border-border transition-all cursor-grab active:cursor-grabbing select-none ${
                  isDragTarget
                    ? "border-primary bg-primary/5"
                    : "border-border bg-background hover:bg-secondary/40"
                } ${isHidden ? "opacity-50" : ""}`}
              >
                <GripVertical className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                <span className="text-base flex-shrink-0">{section.emoji}</span>
                <span className={`flex-1 text-sm font-medium ${isHidden ? "line-through text-muted-foreground" : "text-foreground"}`}>
                  {section.label}
                </span>
                <button
                  onClick={() => toggleHidden(key)}
                  title={isHidden ? "Show section" : "Hide section"}
                  className="p-1.5 rounded hover:bg-secondary transition-colors flex-shrink-0"
                >
                  {isHidden
                    ? <EyeOff className="w-4 h-4 text-muted-foreground" />
                    : <Eye className="w-4 h-4 text-foreground/70" />}
                </button>
              </div>
            );
          })}
        </SettingsSectionBody>

        {/* Footer */}
        {saveError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{saveError}</p>}
        <div className="px-4 pb-4 pt-3 border-t border-border flex gap-2 flex-shrink-0">
          <button
            onClick={reset}
            disabled={saving}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border text-sm text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="flex-1 px-3 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-colors"
          >
            Save
          </button>
        </div>
      </div>
    </div></Modal>
  );
}
