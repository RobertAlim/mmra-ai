/**
 * Renders an inspection drawing (floor plan or photo annotation) as SVG.
 * Used by the interactive editor and the printable report, so both always look the same.
 * For annotations the original photo is only referenced as a background – it is never modified.
 */
import type { PointerEvent as ReactPointerEvent, ReactNode, Ref } from "react";
import { scaledMeters } from "@/lib/inspections/calc";
import type { Drawing, Shape } from "@/lib/inspections/model";

const DEFAULT_COLOR: Record<string, string> = {
  room: "#374151",
  wall: "#111827",
  polygon: "#4b5563",
  cable: "#2563eb",
  dimension: "#b45309",
  camera: "#dc2626",
  nvr: "#111827",
  switch: "#0f766e",
  outlet: "#7c3aed",
  label: "#111827",
  arrow: "#dc2626",
  rect: "#dc2626",
  ellipse: "#dc2626",
  freehand: "#dc2626",
};
export const colorOf = (s: Shape) => s.color || DEFAULT_COLOR[s.type] || "#111827";

const pairs = (p: number[]) => {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < p.length; i += 2) out.push([p[i], p[i + 1]]);
  return out;
};
const ptsAttr = (p: number[]) => pairs(p).map(([x, y]) => `${x},${y}`).join(" ");
const box = (p: number[]) => {
  const [x1 = 0, y1 = 0, x2 = x1, y2 = y1] = p;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
};
const fmtM = (m: number) => `${Math.round(m * 100) / 100} m`;

/** Length label: the technician's measured value wins; a scaled value is marked with ≈. */
export function lengthLabel(s: Shape, pxPerMeter: number | null) {
  if (s.measuredM !== null) return fmtM(s.measuredM);
  const sc = scaledMeters(s.points, pxPerMeter);
  return sc !== null ? `≈${fmtM(sc)}` : "";
}

export function shapeBounds(s: Shape) {
  const ps = pairs(s.points);
  if (!ps.length) return { x: 0, y: 0, w: 0, h: 0 };
  if (["camera", "nvr", "switch", "outlet"].includes(s.type)) return { x: ps[0][0] - 18, y: ps[0][1] - 18, w: 36, h: 36 };
  if (s.type === "label") return { x: ps[0][0] - 4, y: ps[0][1] - 18, w: Math.max(40, (s.text || s.label).length * 8.5), h: 24 };
  const xs = ps.map((p) => p[0]);
  const ys = ps.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function Text({ x, y, children, size = 13, color = "#111827", anchor = "middle" }: { x: number; y: number; children: ReactNode; size?: number; color?: string; anchor?: "middle" | "start" }) {
  return (
    <text x={x} y={y} fontSize={size} fill={color} textAnchor={anchor} fontFamily="system-ui, sans-serif" fontWeight={600} paintOrder="stroke" stroke="#fff" strokeWidth={3} strokeLinejoin="round" style={{ userSelect: "none" }}>
      {children}
    </text>
  );
}

export function ShapeView({ s, pxPerMeter }: { s: Shape; pxPerMeter: number | null }) {
  const c = colorOf(s);
  const ps = pairs(s.points);
  const hit = <polyline points={ptsAttr(s.points)} fill="none" stroke="transparent" strokeWidth={16} />;
  switch (s.type) {
    case "room":
    case "rect": {
      const b = box(s.points);
      const dims = s.type === "room" && pxPerMeter && b.w >= 140 && b.h >= 60 ? `≈${fmtM(b.w / pxPerMeter)} × ${fmtM(b.h / pxPerMeter)}` : "";
      return (
        <g>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} fill={s.type === "room" ? "rgba(190,242,100,0.12)" : "none"} stroke={c} strokeWidth={s.type === "room" ? 3 : 4} />
          {s.label && <Text x={b.x + b.w / 2} y={b.y + b.h / 2}>{s.label}</Text>}
          {dims && <Text x={b.x + b.w / 2} y={b.y + b.h / 2 + 16} size={10} color="#6b7280">{dims}</Text>}
        </g>
      );
    }
    case "ellipse": {
      const b = box(s.points);
      return <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} fill="none" stroke={c} strokeWidth={4} />;
    }
    case "wall":
      return (
        <g>
          {hit}
          <polyline points={ptsAttr(s.points)} fill="none" stroke={c} strokeWidth={7} strokeLinecap="square" strokeLinejoin="miter" />
        </g>
      );
    case "polygon":
      return (
        <g>
          <polygon points={ptsAttr(s.points)} fill="rgba(156,163,175,0.15)" stroke={c} strokeWidth={3} />
          {s.label && ps.length > 0 && <Text x={ps.reduce((a, p) => a + p[0], 0) / ps.length} y={ps.reduce((a, p) => a + p[1], 0) / ps.length}>{s.label}</Text>}
        </g>
      );
    case "freehand":
      return (
        <g>
          {hit}
          <polyline points={ptsAttr(s.points)} fill="none" stroke={c} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case "cable": {
      const mid = ps[Math.floor((ps.length - 1) / 2)] ?? [0, 0];
      const next = ps[Math.floor((ps.length - 1) / 2) + 1] ?? mid;
      const len = lengthLabel(s, pxPerMeter);
      const text = [s.label, s.cableType, len].filter(Boolean).join(" · ");
      return (
        <g>
          {hit}
          <polyline points={ptsAttr(s.points)} fill="none" stroke={c} strokeWidth={3} strokeDasharray="10 6" strokeLinejoin="round" />
          {text && <Text x={(mid[0] + next[0]) / 2} y={(mid[1] + next[1]) / 2 - 6} size={11} color={c}>{text}</Text>}
        </g>
      );
    }
    case "dimension":
    case "arrow": {
      const [a = [0, 0], b = a] = ps;
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const nx = Math.cos(ang + Math.PI / 2) * 8;
      const ny = Math.sin(ang + Math.PI / 2) * 8;
      if (s.type === "arrow") {
        const h1 = [b[0] - 18 * Math.cos(ang - 0.4), b[1] - 18 * Math.sin(ang - 0.4)];
        const h2 = [b[0] - 18 * Math.cos(ang + 0.4), b[1] - 18 * Math.sin(ang + 0.4)];
        return (
          <g>
            {hit}
            <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c} strokeWidth={4} />
            <polygon points={`${b[0]},${b[1]} ${h1[0]},${h1[1]} ${h2[0]},${h2[1]}`} fill={c} />
            {s.label && <Text x={a[0]} y={a[1] - 8} color={c}>{s.label}</Text>}
          </g>
        );
      }
      const label = lengthLabel(s, pxPerMeter) || "length?";
      return (
        <g>
          {hit}
          <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={c} strokeWidth={2} />
          <line x1={a[0] - nx} y1={a[1] - ny} x2={a[0] + nx} y2={a[1] + ny} stroke={c} strokeWidth={2} />
          <line x1={b[0] - nx} y1={b[1] - ny} x2={b[0] + nx} y2={b[1] + ny} stroke={c} strokeWidth={2} />
          <Text x={(a[0] + b[0]) / 2} y={(a[1] + b[1]) / 2 - 7} size={12} color={c}>{label}</Text>
        </g>
      );
    }
    case "camera": {
      const [x, y] = ps[0] ?? [0, 0];
      const fov = s.fov ?? 90;
      const r = 70;
      const a1 = ((s.rotation - fov / 2) * Math.PI) / 180;
      const a2 = ((s.rotation + fov / 2) * Math.PI) / 180;
      const large = fov > 180 ? 1 : 0;
      const wedge = fov >= 360 ? null : `M${x},${y} L${x + r * Math.cos(a1)},${y + r * Math.sin(a1)} A${r},${r} 0 ${large} 1 ${x + r * Math.cos(a2)},${y + r * Math.sin(a2)} Z`;
      return (
        <g>
          {wedge ? <path d={wedge} fill="rgba(220,38,38,0.12)" stroke="rgba(220,38,38,0.4)" /> : <circle cx={x} cy={y} r={r} fill="rgba(220,38,38,0.08)" />}
          <circle cx={x} cy={y} r={11} fill="#fff" stroke={c} strokeWidth={3} />
          <circle cx={x} cy={y} r={4} fill={c} />
          <Text x={x} y={y + 27} size={12} color={c}>{s.label || "CAM"}</Text>
        </g>
      );
    }
    case "nvr":
    case "switch": {
      const [x, y] = ps[0] ?? [0, 0];
      return (
        <g>
          <rect x={x - 20} y={y - 13} width={40} height={26} rx={4} fill={c} />
          <text x={x} y={y + 4} fontSize={11} fill="#fff" textAnchor="middle" fontFamily="system-ui, sans-serif" fontWeight={700} style={{ userSelect: "none" }}>
            {s.type === "nvr" ? "NVR" : "SW"}
          </text>
          {s.label && <Text x={x} y={y + 29} size={11} color={c}>{s.label}</Text>}
        </g>
      );
    }
    case "outlet": {
      const [x, y] = ps[0] ?? [0, 0];
      return (
        <g>
          <circle cx={x} cy={y} r={11} fill="#fff" stroke={c} strokeWidth={3} />
          <line x1={x - 4} y1={y - 5} x2={x - 4} y2={y + 2} stroke={c} strokeWidth={2.5} />
          <line x1={x + 4} y1={y - 5} x2={x + 4} y2={y + 2} stroke={c} strokeWidth={2.5} />
          {s.label && <Text x={x} y={y + 27} size={11} color={c}>{s.label}</Text>}
        </g>
      );
    }
    case "label": {
      const [x, y] = ps[0] ?? [0, 0];
      return <Text x={x} y={y} size={16} color={c} anchor="start">{s.text || s.label || "Label"}</Text>;
    }
  }
}

export function DrawingSvg({
  drawing,
  backgroundUrl,
  selectedId,
  onShapePointerDown,
  svgRef,
  children,
  style,
  showGrid = true,
  ...rest
}: {
  drawing: Drawing;
  backgroundUrl?: string | null;
  selectedId?: string | null;
  onShapePointerDown?: (e: ReactPointerEvent, id: string) => void;
  svgRef?: Ref<SVGSVGElement>;
  children?: ReactNode;
  style?: React.CSSProperties;
  showGrid?: boolean;
} & Omit<React.SVGProps<SVGSVGElement>, "ref" | "style" | "children">) {
  const { width: w, height: h } = drawing;
  const grid = drawing.kind === "FLOORPLAN" && showGrid;
  const step = drawing.pxPerMeter && drawing.pxPerMeter >= 8 ? drawing.pxPerMeter : 20;
  const sel = selectedId ? drawing.shapes.find((s) => s.id === selectedId) : null;
  const sb = sel ? shapeBounds(sel) : null;
  return (
    <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${w} ${h}`} width={w} height={h} style={{ background: "#fff", touchAction: "none", ...style }} {...rest}>
      <defs>
        <pattern id={`grid-${drawing.id}`} width={step} height={step} patternUnits="userSpaceOnUse">
          <path d={`M ${step} 0 L 0 0 0 ${step}`} fill="none" stroke="#eef0ea" strokeWidth={1} />
        </pattern>
      </defs>
      <rect data-bg="1" x={0} y={0} width={w} height={h} fill={grid ? `url(#grid-${drawing.id})` : "#fff"} />
      {backgroundUrl && <image data-bg="1" href={backgroundUrl} x={0} y={0} width={w} height={h} preserveAspectRatio="xMidYMid meet" />}
      {drawing.shapes.map((s) => (
        <g key={s.id} data-shape={s.id} onPointerDown={onShapePointerDown ? (e) => onShapePointerDown(e, s.id) : undefined} style={onShapePointerDown ? { cursor: "move" } : undefined}>
          <ShapeView s={s} pxPerMeter={drawing.pxPerMeter} />
        </g>
      ))}
      {sb && <rect x={sb.x - 6} y={sb.y - 6} width={sb.w + 12} height={sb.h + 12} fill="none" stroke="#65a30d" strokeWidth={2} strokeDasharray="6 4" pointerEvents="none" />}
      {children}
      {drawing.kind === "FLOORPLAN" && drawing.pxPerMeter ? (
        <g pointerEvents="none">
          <line x1={16} y1={h - 18} x2={16 + drawing.pxPerMeter} y2={h - 18} stroke="#111827" strokeWidth={3} />
          <Text x={16} y={h - 26} size={10} anchor="start">1 m (sketch scale – not a measurement)</Text>
        </g>
      ) : null}
    </svg>
  );
}
