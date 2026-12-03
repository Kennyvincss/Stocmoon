"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

/** The StocMoon "S" mark (outline in a 976×976 box). */
export const LOGO_PATH = "M0 278A278 278 0 0 1 278 0H698A278 278 0 0 1 964.8 200H438A112 112 0 0 0 438 424H976V698A278 278 0 0 1 698 976H278A278 278 0 0 1 11.2 776H538A112 112 0 0 0 538 552H0Z";

/** StocMoon mark in the site's violet gradient (`tone="light"`: plain white, for use on purple). */
export function Logo({ className, withText = true, tone = "gradient" }: { className?: string; withText?: boolean; tone?: "gradient" | "light" }) {
  const id = useId().replace(/:/g, "");
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <svg viewBox="0 0 976 976" className="h-7 w-7" aria-hidden>
        {tone === "gradient" && (
          <defs>
            <linearGradient id={`logo-${id}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#b9a6ff" />
              <stop offset="0.5" stopColor="#7c5cff" />
              <stop offset="1" stopColor="#4a26c9" />
            </linearGradient>
          </defs>
        )}
        <path d={LOGO_PATH} fill={tone === "gradient" ? `url(#logo-${id})` : "#ffffff"} />
      </svg>
      {withText && <span className="text-lg">StocMoon</span>}
    </span>
  );
}
