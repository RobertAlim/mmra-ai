import * as React from "react";
import { cn } from "@/lib/cn";

function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      data-slot="input"
      className={cn("h-10 w-full rounded-xl border border-neutral-200 bg-white px-3 text-sm outline-none placeholder:text-neutral-400 focus-visible:border-lime-500 focus-visible:ring-[3px] focus-visible:ring-lime-300/50", className)}
      {...props}
    />
  );
}
export { Input };
