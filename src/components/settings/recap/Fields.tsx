import type { ComponentProps, ReactNode } from "react";

const inputStyle = "block min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1 text-sm font-medium">{label}{children}</label>;
}
export function TextField({ label, ...props }: ComponentProps<"input"> & { label: string }) {
  return <Field label={label}><input className={inputStyle} {...props} /></Field>;
}
export function TextArea({ label, ...props }: ComponentProps<"textarea"> & { label: string }) {
  return <Field label={label}><textarea className={inputStyle} {...props} /></Field>;
}
export function Choice<T extends string>({ label, value, options, onChange, labels }: {
  label: string; value: T; options: readonly T[]; onChange: (value: T) => void; labels?: Partial<Record<T, string>>;
}) {
  return <Field label={label}><select className={inputStyle} value={value} onChange={e => onChange(e.target.value as T)}>
    {options.map(option => <option key={option} value={option}>{labels?.[option] ?? option.replace(/_/g, " ")}</option>)}
  </select></Field>;
}
export function Toggle({ label, ariaLabel, checked, onChange, disabled }: { label: string; ariaLabel?: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return <label className="flex min-h-9 items-center gap-2 text-sm"><input type="checkbox" aria-label={ariaLabel} checked={checked} disabled={disabled}
    onChange={e => onChange(e.target.checked)} />{label}</label>;
}
export function MultiChoice<T extends string>({ label, options, selected = [], onChange }: {
  label: string; options: readonly T[]; selected?: T[]; onChange: (values: T[]) => void;
}) {
  return <fieldset><legend className="text-sm font-medium">{label}</legend><div className="flex flex-wrap gap-x-4">
    {options.map(option => <Toggle key={option} label={option.replace(/_/g, " ")} checked={selected.includes(option)}
      onChange={on => onChange(on ? [...selected, option] : selected.filter(v => v !== option))} />)}
  </div></fieldset>;
}
