/** Lightweight, dependency-free SVG charts for the dashboard (server-rendered). */

export function DonutChart({ data, total, label }: { data: { label: string; value: number; color: string }[]; total: number; label: string }) {
  const r = 70;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const segments = total > 0 ? data.filter((d) => d.value > 0) : [];
  return (
    <svg viewBox="0 0 200 200" className="size-44 shrink-0" role="img" aria-label={`${total} ${label}`}>
      <circle cx="100" cy="100" r={r} fill="none" stroke="#eef0ea" strokeWidth="34" />
      {segments.map((d) => {
        const len = (d.value / total) * c;
        const el = <circle key={d.label} cx="100" cy="100" r={r} fill="none" stroke={d.color} strokeWidth="34" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} transform="rotate(-90 100 100)" />;
        offset += len;
        return el;
      })}
      <circle cx="100" cy="100" r="50" fill="#fff" />
      <text x="100" y="98" textAnchor="middle" className="fill-neutral-900" style={{ font: "700 30px Poppins, sans-serif" }}>{total}</text>
      <text x="100" y="120" textAnchor="middle" className="fill-neutral-600" style={{ font: "500 13px Poppins, sans-serif" }}>{label}</text>
    </svg>
  );
}

export function AreaLineChart({ points }: { points: { label: string; value: number }[] }) {
  const W = 460;
  const H = 190;
  const pad = { l: 30, r: 18, t: 34, b: 26 };
  const max = Math.max(5, ...points.map((p) => p.value));
  const niceMax = Math.ceil(max / 5) * 5;
  const x = (i: number) => pad.l + (i * (W - pad.l - pad.r)) / Math.max(1, points.length - 1);
  const y = (v: number) => pad.t + (1 - v / niceMax) * (H - pad.t - pad.b);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1)},${H - pad.b} L${x(0)},${H - pad.b} Z`;
  const ticks = [0, 1, 2, 3, 4, 5].map((i) => (niceMax / 5) * i);
  const last = points[points.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Monthly activity">
      <defs>
        <linearGradient id="actFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#84cc16" stopOpacity="0.45" />
          <stop offset="1" stopColor="#84cc16" stopOpacity="0.03" />
        </linearGradient>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#eef0ea" />
          <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" style={{ font: "11px Poppins, sans-serif" }} className="fill-neutral-500">{Math.round(t)}</text>
        </g>
      ))}
      <path d={area} fill="url(#actFill)" />
      <path d={line} fill="none" stroke="#4d7c0f" strokeWidth="2.2" />
      {points.map((p, i) => (
        <g key={p.label}>
          <circle cx={x(i)} cy={y(p.value)} r="4" fill="#fff" stroke="#4d7c0f" strokeWidth="2" />
          <text x={x(i)} y={H - 6} textAnchor="middle" style={{ font: "11px Poppins, sans-serif" }} className="fill-neutral-600">{p.label}</text>
        </g>
      ))}
      {last && (
        <g>
          <circle cx={x(points.length - 1)} cy={y(last.value)} r="6" fill="#a3e635" stroke="#fff" strokeWidth="2" />
          <rect x={x(points.length - 1) - 62} y={Math.max(2, y(last.value) - 32)} width="80" height="22" rx="6" fill="#14532d" />
          <text x={x(points.length - 1) - 22} y={Math.max(2, y(last.value) - 32) + 15} textAnchor="middle" fill="#fff" style={{ font: "600 11px Poppins, sans-serif" }}>
            {last.value} activities
          </text>
        </g>
      )}
    </svg>
  );
}
