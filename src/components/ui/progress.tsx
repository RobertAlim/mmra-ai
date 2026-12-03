import { cn } from "@/lib/cn";

export function Progress({ value, className }: { value: number; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div data-slot="progress" className={cn("h-2 w-full overflow-hidden rounded-full bg-neutral-200", className)} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-gradient-to-r from-lime-400 to-lime-500" style={{ width: `${v}%` }} />
    </div>
  );
}
