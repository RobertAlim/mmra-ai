"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { moveLeadStage } from "@/app/actions/sales";

export interface KCard {
  id: string;
  title: string;
  company: string;
  score: number;
  priority: string;
  value: string;
}
export interface KColumn {
  key: string;
  label: string;
  locked: boolean;
  total: string;
  cards: KCard[];
}

export function Kanban({ columns }: { columns: KColumn[] }) {
  const router = useRouter();
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <>
      {error && <div className="flash error">{error}</div>}
      {pending && <div className="small muted">Updating…</div>}
      <div className="kanban">
        {columns.map((col) => (
          <div
            key={col.key}
            className={`kcol ${col.locked ? "locked" : ""} ${over === col.key ? "over" : ""}`}
            onDragOver={(e) => {
              if (!col.locked) {
                e.preventDefault();
                setOver(col.key);
              }
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const id = e.dataTransfer.getData("text/lead");
              if (!id) return;
              start(async () => {
                const r = await moveLeadStage(id, col.key);
                setError(r.ok ? null : r.error);
                router.refresh();
              });
            }}
            title={col.locked ? "Set only by the approval workflow" : "Drop a lead here"}
          >
            <h3>
              <span>{col.label}{col.locked ? " 🔒" : ""}</span>
              <span className="muted">{col.cards.length}</span>
            </h3>
            <div className="small muted" style={{ margin: "-6px 4px 8px" }}>{col.total}</div>
            {col.cards.map((c) => (
              <div key={c.id} className="kcard" draggable onDragStart={(e) => e.dataTransfer.setData("text/lead", c.id)}>
                <div className="t"><Link href={`/sales/leads/${c.id}`}>{c.title}</Link></div>
                <div className="muted">{c.company}</div>
                <div className="row between" style={{ marginTop: 4 }}>
                  <span className={`badge ${c.priority === "HIGH" ? "bad" : c.priority === "MEDIUM" ? "warn" : "mute"}`}>{c.score}</span>
                  <span>{c.value}</span>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
