import { CalendarClock } from "lucide-react";

/** Honest placeholder for modules scheduled in a later phase (no fake data). */
export function PhasePlaceholder({ title, phase, intent, affects }: { title: string; phase: number; intent: string[]; affects: string[] }) {
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-5 flex items-center gap-3">
        <div className="flex size-12 items-center justify-center rounded-2xl bg-neutral-900 text-lime-300"><CalendarClock /></div>
        <div>
          <h1>{title}</h1>
          <p className="text-neutral-500">Scheduled for Phase {phase}. Not active yet – nothing on this page is simulated.</p>
        </div>
      </div>
      <div className="card">
        <h2>Intended behaviour</h2>
        <ul className="list-disc space-y-1 pl-5">{intent.map((i) => <li key={i}>{i}</li>)}</ul>
      </div>
      <div className="card">
        <h2>How it affects existing modules</h2>
        <ul className="list-disc space-y-1 pl-5">{affects.map((i) => <li key={i}>{i}</li>)}</ul>
      </div>
    </div>
  );
}
