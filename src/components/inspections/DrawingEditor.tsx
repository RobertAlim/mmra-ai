"use client";
/**
 * Touch-friendly 2D sketch editor for floor plans and photo annotations.
 * Shapes are stored as data (never baked into an image), with undo / redo and SVG / PNG export.
 * Lengths drawn here are sketches: a technician-entered value is required for real measurements.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { CableTypeSetting } from "@/lib/inspections/calc";
import { CAMERA_TYPES, type Drawing, type Shape, type ShapeType } from "@/lib/inspections/model";
import { DrawingSvg, ShapeView, lengthLabel } from "./DrawingSvg";

type Tool = "select" | ShapeType;
const FLOOR_TOOLS: { key: Tool; label: string; hint: string }[] = [
  { key: "select", label: "Select", hint: "Tap a shape to edit, drag to move" },
  { key: "room", label: "Room", hint: "Drag to draw a room" },
  { key: "wall", label: "Wall", hint: "Tap points, then Finish" },
  { key: "polygon", label: "Area", hint: "Tap corners, then Finish" },
  { key: "dimension", label: "Dimension", hint: "Drag between two points, then enter the measured length" },
  { key: "cable", label: "Cable route", hint: "Tap points along the route, then Finish" },
  { key: "camera", label: "Camera", hint: "Tap to place a camera" },
  { key: "nvr", label: "NVR", hint: "Tap to place the recorder" },
  { key: "switch", label: "Switch", hint: "Tap to place a network switch" },
  { key: "outlet", label: "Outlet", hint: "Tap to place a power outlet" },
  { key: "label", label: "Text", hint: "Tap to place a label" },
];
const ANNOTATE_TOOLS: { key: Tool; label: string; hint: string }[] = [
  { key: "select", label: "Select", hint: "Tap a mark to edit, drag to move" },
  { key: "arrow", label: "Arrow", hint: "Drag to draw an arrow" },
  { key: "rect", label: "Box", hint: "Drag to draw a box" },
  { key: "ellipse", label: "Circle", hint: "Drag to draw a circle" },
  { key: "freehand", label: "Pen", hint: "Draw freely" },
  { key: "dimension", label: "Dimension", hint: "Drag, then enter the measured length" },
  { key: "camera", label: "Camera", hint: "Tap to mark a camera position" },
  { key: "cable", label: "Cable route", hint: "Tap points, then Finish" },
  { key: "label", label: "Text", hint: "Tap to place a label" },
];
const DRAG_TOOLS: Tool[] = ["room", "rect", "ellipse", "arrow", "dimension"];
const MULTI_TOOLS: Tool[] = ["wall", "polygon", "cable"];
const POINT_TOOLS: Tool[] = ["camera", "nvr", "switch", "outlet", "label"];
const COLORS = ["", "#dc2626", "#2563eb", "#16a34a", "#f59e0b", "#7c3aed", "#111827"];

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function blankShape(type: ShapeType, points: number[], extra: Partial<Shape> = {}): Shape {
  return { id: uid(), type, points, label: "", text: "", color: "", rotation: 0, fov: type === "camera" ? 90 : null, cameraType: "", cableType: "", measuredM: null, ...extra };
}

export function DrawingEditor({
  drawing,
  onChange,
  readOnly,
  backgroundUrl,
  cableTypes,
}: {
  drawing: Drawing;
  onChange: (d: Drawing) => void;
  readOnly: boolean;
  backgroundUrl?: string | null;
  cableTypes: CableTypeSetting[];
}) {
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<number[] | null>(null);
  const [snap, setSnap] = useState(drawing.kind === "FLOORPLAN");
  const [zoom, setZoom] = useState(1);
  const undo = useRef<Shape[][]>([]);
  const redo = useRef<Shape[][]>([]);
  const [, force] = useState(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: string; x: number; y: number; orig: number[]; moved: boolean } | null>(null);
  const drawingRef = useRef(drawing);
  drawingRef.current = drawing;

  // Reset history when switching to another drawing.
  useEffect(() => {
    undo.current = [];
    redo.current = [];
    setSelected(null);
    setDraft(null);
    setTool("select");
  }, [drawing.id]);

  const tools = drawing.kind === "FLOORPLAN" ? FLOOR_TOOLS : ANNOTATE_TOOLS;
  const commit = useCallback(
    (shapes: Shape[], history = true) => {
      if (history) {
        undo.current.push(drawingRef.current.shapes);
        if (undo.current.length > 100) undo.current.shift();
        redo.current = [];
      }
      onChange({ ...drawingRef.current, shapes });
    },
    [onChange],
  );

  const toPoint = (e: { clientX: number; clientY: number }, doSnap = snap) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    const g = 10;
    const x = Math.max(0, Math.min(drawing.width, doSnap ? Math.round(p.x / g) * g : p.x));
    const y = Math.max(0, Math.min(drawing.height, doSnap ? Math.round(p.y / g) * g : p.y));
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  };

  const nextLabel = (prefix: string, type: ShapeType) => {
    const used = new Set(drawing.shapes.filter((s) => s.type === type).map((s) => s.label));
    let i = drawing.shapes.filter((s) => s.type === type).length + 1;
    while (used.has(`${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  };

  const finishMulti = () => {
    if (!draft) return;
    // The last pair is the moving cursor point; drop it and collapse repeated taps (double-click).
    const fixed: number[] = [];
    const raw = draft.slice(0, -2);
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const n = fixed.length;
      if (n >= 2 && Math.hypot(raw[i] - fixed[n - 2], raw[i + 1] - fixed[n - 1]) < 2) continue;
      fixed.push(raw[i], raw[i + 1]);
    }
    const min = tool === "polygon" ? 6 : 4;
    if (fixed.length >= min) {
      const s = blankShape(tool as ShapeType, fixed, tool === "cable" ? { cableType: cableTypes[0]?.key ?? "", label: "" } : {});
      commit([...drawing.shapes, s]);
      setSelected(s.id);
    }
    setDraft(null);
  };

  const onBgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (readOnly) return;
    const target = e.target as Element;
    if (tool === "select") {
      if (!target.closest("[data-shape]")) setSelected(null);
      return;
    }
    const p = toPoint(e);
    if (DRAG_TOOLS.includes(tool) || tool === "freehand") {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDraft([...p, ...p]);
    } else if (MULTI_TOOLS.includes(tool)) {
      setDraft((d) => (d ? [...d.slice(0, -2), ...p, ...p] : [...p, ...p]));
    } else if (POINT_TOOLS.includes(tool)) {
      const extra: Partial<Shape> =
        tool === "camera" ? { label: nextLabel("C", "camera"), cameraType: "BULLET" } : tool === "nvr" ? { label: "" } : tool === "label" ? { text: "Label" } : {};
      const s = blankShape(tool as ShapeType, p, extra);
      commit([...drawing.shapes, s]);
      setSelected(s.id);
      setTool("select");
    }
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (drag.current) {
      const p = toPoint(e, false);
      const dx = p[0] - drag.current.x;
      const dy = p[1] - drag.current.y;
      if (!drag.current.moved && Math.hypot(dx, dy) < 3) return;
      if (!drag.current.moved) {
        undo.current.push(drawingRef.current.shapes);
        redo.current = [];
        drag.current.moved = true;
      }
      const orig = drag.current.orig;
      const id = drag.current.id;
      onChange({ ...drawingRef.current, shapes: drawingRef.current.shapes.map((s) => (s.id === id ? { ...s, points: orig.map((v, i) => Math.round((v + (i % 2 ? dy : dx)) * 10) / 10) } : s)) });
      return;
    }
    if (!draft) return;
    const p = toPoint(e);
    if (tool === "freehand") {
      if (e.buttons === 0) return;
      const lx = draft[draft.length - 2];
      const ly = draft[draft.length - 1];
      if (Math.hypot(p[0] - lx, p[1] - ly) > 3) setDraft([...draft, ...toPoint(e, false)]);
    } else if (DRAG_TOOLS.includes(tool)) {
      if (e.buttons === 0) return;
      setDraft([draft[0], draft[1], ...p]);
    } else if (MULTI_TOOLS.includes(tool)) {
      setDraft([...draft.slice(0, -2), ...p]);
    }
  };

  const onPointerUp = () => {
    if (drag.current) {
      drag.current = null;
      return;
    }
    if (!draft) return;
    if (DRAG_TOOLS.includes(tool) || tool === "freehand") {
      const big = tool === "freehand" ? draft.length >= 6 : Math.hypot(draft[2] - draft[0], draft[3] - draft[1]) > 8;
      if (big) {
        const s = blankShape(tool as ShapeType, draft);
        commit([...drawing.shapes, s]);
        if (tool !== "freehand") {
          setSelected(s.id);
          if (tool === "dimension") setTool("select");
        }
      }
      setDraft(null);
    }
  };

  const onShapePointerDown = (e: ReactPointerEvent, id: string) => {
    if (readOnly || tool !== "select") return;
    e.stopPropagation();
    setSelected(id);
    const s = drawing.shapes.find((x) => x.id === id);
    if (!s) return;
    svgRef.current?.setPointerCapture(e.pointerId);
    const p = toPoint(e, false);
    drag.current = { id, x: p[0], y: p[1], orig: s.points, moved: false };
  };

  const doUndo = () => {
    const prev = undo.current.pop();
    if (!prev) return;
    redo.current.push(drawing.shapes);
    onChange({ ...drawing, shapes: prev });
    setSelected(null);
    force((n) => n + 1);
  };
  const doRedo = () => {
    const next = redo.current.pop();
    if (!next) return;
    undo.current.push(drawing.shapes);
    onChange({ ...drawing, shapes: next });
    force((n) => n + 1);
  };
  const remove = () => {
    if (!selected) return;
    commit(drawing.shapes.filter((s) => s.id !== selected));
    setSelected(null);
  };
  const patchSelected = (patch: Partial<Shape>) => commit(drawing.shapes.map((s) => (s.id === selected ? { ...s, ...patch } : s)));

  useEffect(() => {
    if (readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        doRedo();
      } else if (e.key === "Escape") {
        setDraft(null);
        setTool("select");
      } else if (e.key === "Enter") finishMulti();
      else if ((e.key === "Delete" || e.key === "Backspace") && selected) remove();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ── Export ──
  const serialize = () => {
    const svg = svgRef.current!.cloneNode(true) as SVGSVGElement;
    svg.querySelectorAll("[data-ui]").forEach((n) => n.remove());
    svg.removeAttribute("style");
    return { svg, text: new XMLSerializer().serializeToString(svg) };
  };
  const save = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const fileBase = (drawing.title || (drawing.kind === "FLOORPLAN" ? "floor-plan" : "annotation")).replace(/[^\w-]+/g, "-");
  const exportSvg = () => {
    const { svg } = serialize();
    svg.querySelectorAll("image").forEach((n) => n.remove()); // the photo stays in storage; export the marks
    save(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }), `${fileBase}.svg`);
  };
  const exportPng = async () => {
    const { svg } = serialize();
    svg.querySelectorAll("image").forEach((n) => n.remove());
    const canvas = document.createElement("canvas");
    canvas.width = drawing.width;
    canvas.height = drawing.height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const load = (src: string, cors = false) =>
      new Promise<HTMLImageElement>((res, rej) => {
        const img = new Image();
        if (cors) img.crossOrigin = "anonymous";
        img.onload = () => res(img);
        img.onerror = rej;
        img.src = src;
      });
    if (backgroundUrl) {
      try {
        const bg = await load(backgroundUrl, true);
        const s = Math.min(drawing.width / bg.naturalWidth, drawing.height / bg.naturalHeight);
        ctx.drawImage(bg, (drawing.width - bg.naturalWidth * s) / 2, (drawing.height - bg.naturalHeight * s) / 2, bg.naturalWidth * s, bg.naturalHeight * s);
      } catch {
        /* photo not readable cross-origin – export the marks only */
      }
    }
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
    try {
      const overlay = await load(url);
      ctx.drawImage(overlay, 0, 0);
      canvas.toBlob((b) => b && save(b, `${fileBase}.png`), "image/png");
    } catch {
      exportSvg();
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const sel = drawing.shapes.find((s) => s.id === selected) ?? null;
  const hint = tools.find((t) => t.key === tool)?.hint;
  const draftShape = draft ? blankShape((tool === "select" ? "freehand" : tool) as ShapeType, draft) : null;

  return (
    <div className="space-y-2">
      {!readOnly && (
        <div className="no-print flex flex-wrap items-center gap-1.5">
          {tools.map((t) => (
            <button key={t.key} type="button" className={`small ${tool === t.key ? "" : "secondary"}`} onClick={() => { setDraft(null); setTool(t.key); }}>
              {t.label}
            </button>
          ))}
          <span className="mx-1 h-5 w-px bg-neutral-200" />
          <button type="button" className="small secondary" onClick={doUndo} disabled={!undo.current.length} title="Undo (Ctrl+Z)">Undo</button>
          <button type="button" className="small secondary" onClick={doRedo} disabled={!redo.current.length} title="Redo (Ctrl+Y)">Redo</button>
          {draft && MULTI_TOOLS.includes(tool) && <button type="button" className="small ok" onClick={finishMulti}>Finish</button>}
          {draft && <button type="button" className="small secondary" onClick={() => setDraft(null)}>Cancel</button>}
        </div>
      )}
      <div className="no-print flex flex-wrap items-center gap-2 text-xs text-neutral-600">
        {!readOnly && hint && <span className="rounded-full bg-lime-50 px-2 py-0.5 text-lime-900">{hint}</span>}
        <span className="ml-auto flex items-center gap-1">
          <button type="button" className="small secondary" onClick={() => setZoom((z) => Math.max(0.25, Math.round((z - 0.25) * 100) / 100))}>−</button>
          <span className="w-10 text-center">{Math.round(zoom * 100)}%</span>
          <button type="button" className="small secondary" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>+</button>
          {drawing.kind === "FLOORPLAN" && !readOnly && (
            <label className="check ml-2" style={{ margin: 0 }}>
              <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Snap to grid
            </label>
          )}
          <button type="button" className="small secondary" onClick={exportSvg}>SVG</button>
          <button type="button" className="small secondary" onClick={exportPng}>PNG</button>
        </span>
      </div>
      <div className="overflow-auto rounded-xl border border-neutral-200 bg-neutral-50" style={{ maxHeight: "70vh" }}>
        <DrawingSvg
          drawing={drawing}
          backgroundUrl={backgroundUrl}
          selectedId={selected}
          svgRef={svgRef}
          onShapePointerDown={readOnly ? undefined : onShapePointerDown}
          onPointerDown={onBgPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={() => MULTI_TOOLS.includes(tool) && finishMulti()}
          style={{ width: drawing.width * zoom, height: drawing.height * zoom, maxWidth: "none", display: "block", cursor: tool === "select" ? "default" : "crosshair" }}
        >
          {draftShape && (
            <g data-ui="1" opacity={0.6} pointerEvents="none">
              <ShapeView s={draftShape} pxPerMeter={drawing.pxPerMeter} />
            </g>
          )}
        </DrawingSvg>
      </div>

      {sel && !readOnly && (
        <div className="no-print rounded-xl border border-lime-200 bg-lime-50/50 p-3">
          <div className="row between" style={{ marginBottom: 6 }}>
            <b className="text-sm capitalize">{sel.type === "nvr" ? "NVR" : sel.type} properties</b>
            <button type="button" className="small danger" onClick={remove}>Delete</button>
          </div>
          <div className="grid g4" style={{ gap: 10 }}>
            {sel.type === "label" ? (
              <div className="field" style={{ gridColumn: "span 2" }}>
                <label>Text</label>
                <input value={sel.text} onChange={(e) => patchSelected({ text: e.target.value })} autoFocus />
              </div>
            ) : (
              <div className="field">
                <label>Label</label>
                <input value={sel.label} onChange={(e) => patchSelected({ label: e.target.value })} placeholder={sel.type === "camera" ? "C1" : ""} />
              </div>
            )}
            {sel.type === "camera" && (
              <>
                <div className="field">
                  <label>Camera type</label>
                  <select value={sel.cameraType} onChange={(e) => patchSelected({ cameraType: e.target.value })}>
                    <option value="">—</option>
                    {CAMERA_TYPES.map((t) => <option key={t} value={t}>{t.toLowerCase()}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>Direction ({Math.round(sel.rotation)}°)</label>
                  <input type="range" min={0} max={359} value={sel.rotation} onChange={(e) => patchSelected({ rotation: Number(e.target.value) })} />
                </div>
                <div className="field">
                  <label>Field of view ({sel.fov ?? 90}°)</label>
                  <input type="range" min={20} max={360} value={sel.fov ?? 90} onChange={(e) => patchSelected({ fov: Number(e.target.value) })} />
                </div>
              </>
            )}
            {sel.type === "cable" && (
              <div className="field">
                <label>Cable type</label>
                <select value={sel.cableType} onChange={(e) => patchSelected({ cableType: e.target.value })}>
                  <option value="">—</option>
                  {cableTypes.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
              </div>
            )}
            {(sel.type === "dimension" || sel.type === "cable") && (
              <div className="field">
                <label>Measured length (m)</label>
                <input
                  inputMode="decimal"
                  defaultValue={sel.measuredM ?? ""}
                  key={sel.id}
                  placeholder="enter measured value"
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    const n = v === "" ? null : Number(v);
                    if (n === null || (Number.isFinite(n) && n >= 0)) patchSelected({ measuredM: n });
                  }}
                />
                <div className="small muted">{sel.measuredM === null ? `Sketch only ${lengthLabel({ ...sel, measuredM: null }, drawing.pxPerMeter) || ""} – enter the measured value` : "Technician-entered value"}</div>
              </div>
            )}
            {!["label"].includes(sel.type) && (
              <div className="field">
                <label>Notes</label>
                <input value={sel.text} onChange={(e) => patchSelected({ text: e.target.value })} />
              </div>
            )}
            <div className="field">
              <label>Colour</label>
              <div className="flex gap-1">
                {COLORS.map((c) => (
                  <button
                    key={c || "default"}
                    type="button"
                    aria-label={c || "default colour"}
                    onClick={() => patchSelected({ color: c })}
                    className="size-7 rounded-full border-2 p-0"
                    style={{ background: c || "linear-gradient(135deg,#fff 45%,#9ca3af 55%)", borderColor: sel.color === c ? "#111827" : "#e5e7eb", minWidth: 0, boxShadow: "none" }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
