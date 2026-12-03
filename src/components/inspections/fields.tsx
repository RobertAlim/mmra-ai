"use client";
/** Small controlled inputs for the inspection editor (mobile friendly, null-safe numbers). */
import { useEffect, useState } from "react";

export function NumInput({
  value,
  onChange,
  disabled,
  placeholder,
  integer,
  min = 0,
  max,
  className,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  disabled?: boolean;
  placeholder?: string;
  integer?: boolean;
  min?: number;
  max?: number;
  className?: string;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const parsed = text.trim() === "" ? null : Number(text);
    if (parsed !== value) setText(value === null ? "" : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      inputMode={integer ? "numeric" : "decimal"}
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      className={className}
      style={bad ? { borderColor: "#dc2626" } : undefined}
      onChange={(e) => {
        const t = e.target.value.replace(",", ".");
        setText(t);
        if (t.trim() === "") {
          setBad(false);
          onChange(null);
          return;
        }
        const n = Number(t);
        const ok = Number.isFinite(n) && n >= min && (max === undefined || n <= max) && (!integer || Number.isInteger(n));
        setBad(!ok);
        if (ok) onChange(n);
      }}
    />
  );
}

export function TriSelect({ value, onChange, disabled, yes = "Yes", no = "No" }: { value: boolean | null; onChange: (v: boolean | null) => void; disabled?: boolean; yes?: string; no?: string }) {
  return (
    <select value={value === null ? "" : value ? "1" : "0"} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "1")}>
      <option value="">Not recorded</option>
      <option value="1">{yes}</option>
      <option value="0">{no}</option>
    </select>
  );
}

export function F({ label, children, hint, span }: { label: string; children: React.ReactNode; hint?: string; span?: number }) {
  return (
    <div className="field" style={span ? { gridColumn: `span ${span}` } : undefined}>
      <label>{label}</label>
      {children}
      {hint && <div className="small muted">{hint}</div>}
    </div>
  );
}

export const fmt = (n: number, d = 2) => (Number.isFinite(n) ? n.toLocaleString("en-PH", { maximumFractionDigits: d }) : "—");
