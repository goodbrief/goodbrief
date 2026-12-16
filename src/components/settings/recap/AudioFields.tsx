import { Button } from "@/components/ui/button";
import {
  MAX_DISCUSSION_HOSTS,
  MIN_DISCUSSION_HOSTS,
  type AudioFormat,
  type AudioHost,
  type EditionAudio,
} from "@/lib/recapModulesApi";
import { TextArea, TextField, Toggle } from "./Fields";

const emptyHost = (): AudioHost => ({ name: "", role: "", voice: "" });

export function AudioFields({
  value,
  onChange,
}: {
  value: EditionAudio;
  onChange: (audio: EditionAudio) => void;
}) {
  return (
    <details className="min-w-0">
      <summary>Podcast formats</summary>
      <div className="grid gap-3 py-3">
        {value.formats.map((format, formatIndex) => {
          const isDiscussion = format.kind === "discussion";
          const update = (patch: Partial<AudioFormat>) => {
            onChange({
              ...value,
              formats: value.formats.map((item, i) => (i === formatIndex ? { ...item, ...patch } : item)),
            });
          };

          const toggleFormat = (enabled: boolean) => {
            if (isDiscussion && enabled && format.hosts.length < MIN_DISCUSSION_HOSTS) {
              const hosts = [...format.hosts];
              while (hosts.length < MIN_DISCUSSION_HOSTS) hosts.push(emptyHost());
              update({ enabled, hosts });
              return;
            }
            update({ enabled });
          };

          const updateHost = (hostIndex: number, fields: Partial<AudioHost>) => {
            update({
              hosts: format.hosts.map((host, i) => (i === hostIndex ? { ...host, ...fields } : host)),
            });
          };

          return (
            <fieldset key={format.kind} className="grid min-w-0 gap-3 border-t pt-3 first:border-t-0 first:pt-0">
              <Toggle
                label={isDiscussion ? "Enable discussion" : "Enable read-aloud"}
                checked={format.enabled}
                onChange={toggleFormat}
              />
              <TextArea
                label={isDiscussion ? "Discussion prompt" : "Read-aloud delivery style (Gemini 3.8 only)"}
                rows={isDiscussion ? 5 : 2}
                value={format.prompt}
                maxLength={isDiscussion ? 8000 : 300}
                required={isDiscussion && format.enabled}
                onChange={(e) => update({ prompt: e.target.value })}
              />
              {isDiscussion && (
                <p className="text-xs text-muted-foreground">
                  Configure {MIN_DISCUSSION_HOSTS} to {MAX_DISCUSSION_HOSTS} hosts with distinct names, roles and voice IDs for your speech provider before enabling discussion.
                </p>
              )}
              {format.hosts.map((host, hostIndex) => {
                const label = isDiscussion ? `Host ${hostIndex + 1}` : "Narrator";
                const hostRequired = !isDiscussion || format.enabled;
                const canRemove = isDiscussion && (!format.enabled || format.hosts.length > MIN_DISCUSSION_HOSTS);
                return (
                  <div
                    key={hostIndex}
                    className={
                      isDiscussion
                        ? "grid min-w-0 items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]"
                        : "grid min-w-0 gap-2 sm:grid-cols-3"
                    }
                  >
                    <TextField
                      label={`${label} name`}
                      value={host.name}
                      required={hostRequired}
                      maxLength={60}
                      onChange={(e) => updateHost(hostIndex, { name: e.target.value })}
                    />
                    <TextField
                      label={`${label} role`}
                      value={host.role}
                      required={hostRequired}
                      maxLength={240}
                      onChange={(e) => updateHost(hostIndex, { role: e.target.value })}
                    />
                    <TextField
                      label={`${label} voice`}
                      value={host.voice}
                      required={isDiscussion && format.enabled}
                      placeholder={isDiscussion ? "Provider voice ID" : "Use saved voice"}
                      maxLength={160}
                      onChange={(e) => updateHost(hostIndex, { voice: e.target.value })}
                    />
                    {isDiscussion && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!canRemove}
                        aria-label={`Remove ${label}`}
                        onClick={() => update({ hosts: format.hosts.filter((_, i) => i !== hostIndex) })}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                );
              })}
              {isDiscussion && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="justify-self-start"
                  disabled={format.hosts.length >= MAX_DISCUSSION_HOSTS}
                  onClick={() => update({ hosts: [...format.hosts, emptyHost()] })}
                >
                  Add host
                </Button>
              )}
              {isDiscussion && (
                <TextField
                  label="Coverage target (%)"
                  type="number"
                  min={1}
                  max={100}
                  required={format.enabled}
                  value={Number.isNaN(format.coverage_target) ? "" : format.coverage_target}
                  onChange={(e) => update({ coverage_target: e.target.valueAsNumber })}
                />
              )}
              <TextArea
                label={`${isDiscussion ? "Discussion" : "Read-aloud"} section order`}
                rows={3}
                placeholder="One heading per line"
                value={format.section_order.join("\n")}
                onChange={(e) => update({ section_order: e.target.value ? e.target.value.split("\n") : [] })}
              />
            </fieldset>
          );
        })}
        <p className="text-xs text-muted-foreground">
          Use voice IDs for your speech provider. Unlisted headings follow in recap order. Generating uses speech quota. Discussion also uses the edition’s AI model.
        </p>
      </div>
    </details>
  );
}
