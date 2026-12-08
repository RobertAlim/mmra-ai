/**
 * Official MMRA IT Solutions logo (public/brand/mmra-logo.png – taken unchanged from the approved design).
 * The artwork is never recoloured or re-typeset. On light backgrounds it sits on a dark plate so the
 * white lettering stays visible. To use a higher-resolution master, replace the PNG with the same name.
 */
import { cn } from "@/lib/cn";

const RATIO = 190 / 61; // native width / height of the logo artwork – always preserved

export function BrandLogo({ height = 56, onLight = false, className }: { height?: number; onLight?: boolean; className?: string }) {
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/brand/mmra-logo.png"
      alt="MMRA IT Solutions"
      width={Math.round(height * RATIO)}
      height={height}
      style={{ height, width: "auto", aspectRatio: `${RATIO}`, objectFit: "contain" }}
      className={cn("block max-w-none select-none", !onLight && className)}
      draggable={false}
    />
  );
  if (!onLight) return img;
  return <span className={cn("inline-flex rounded-xl bg-[#14171a] px-4 py-3", className)}>{img}</span>;
}
