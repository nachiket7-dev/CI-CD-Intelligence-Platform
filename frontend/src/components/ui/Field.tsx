import type { SelectHTMLAttributes } from "react";

interface Props extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  options: { value: string; label: string }[];
  stacked?: boolean;
}

export function SelectField({ label, options, id, name, stacked = false, className, ...rest }: Props) {
  const fieldId = id ?? `field-${name ?? label.toLowerCase().replace(/\s+/g, "-")}`;
  if (stacked) {
    return (
      <div>
        <label htmlFor={fieldId} className="block text-sm text-muted">
          {label}
        </label>
        <select
          id={fieldId}
          name={name ?? fieldId}
          className={`mt-1.5 h-9 w-full truncate rounded-pill border border-rule-2 bg-paper pl-3 pr-8 text-sm text-ink pointer-coarse:h-11 ${className ?? ""}`}
          {...rest}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <label htmlFor={fieldId} className="flex flex-wrap items-center gap-2 text-sm text-muted">
      <span className="shrink-0">{label}</span>
      <select
        id={fieldId}
        name={name ?? fieldId}
        className={`h-9 max-w-[calc(100vw-3rem)] sm:max-w-xs truncate rounded-pill border border-rule-2 bg-paper pl-2.5 pr-8 text-ink pointer-coarse:h-11 ${className ?? ""}`}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
