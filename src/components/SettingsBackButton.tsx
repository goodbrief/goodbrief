import { ArrowLeft } from 'lucide-react';

export default function SettingsBackButton({ onBack }: { onBack?: () => void }) {
  if (!onBack) return null;
  return <button type="button" onClick={onBack} aria-label="Back to Settings" title="Back to Settings"
    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-secondary transition-colors">
    <ArrowLeft className="h-5 w-5" aria-hidden="true" />
  </button>;
}
