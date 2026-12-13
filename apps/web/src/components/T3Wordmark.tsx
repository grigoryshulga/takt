import type { SVGProps } from "react";

import { cn } from "../lib/utils";

export interface TaktLogoProps extends SVGProps<SVGSVGElement> {
  readonly accentClassName?: string | undefined;
}

export function T3Wordmark({ accentClassName, className, ...props }: TaktLogoProps) {
  return (
    <svg
      {...props}
      className={className}
      fill="none"
      viewBox="0 0 64 64"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M8 8 H24 L40 24 V56 H32 L24 48 V24 H8 Z" fill="currentColor" />
      <path className={cn("fill-brand-accent", accentClassName)} d="M32 8 H48 L56 16 V24 H48 Z" />
    </svg>
  );
}

export function TaktLogo({ accentClassName, className, ...props }: TaktLogoProps) {
  return (
    <svg
      {...props}
      className={className}
      fill="none"
      viewBox="7.6 15.1 123.4 33.8"
      xmlns="http://www.w3.org/2000/svg"
    >
      <g transform="translate(2, 9.6) scale(0.7)">
        <path d="M8 8 H24 L40 24 V56 H32 L24 48 V24 H8 Z" fill="currentColor" />
        <path className={cn("fill-brand-accent", accentClassName)} d="M32 8 H48 L56 16 V24 H48 Z" />
      </g>
      <path
        d="M60.27 47.4V20.03H51V16.04H74.43V20.03H65.2V47.4Z M79.36 47.94Q76.76 47.94 74.95 47.02Q73.13 46.1 72.21 44.58Q71.29 43.05 71.29 41.26Q71.29 37.72 73.85 35.8Q76.4 33.87 80.57 33.87Q82.45 33.87 83.93 34.16Q85.41 34.45 86.35 34.77V33.74Q86.35 31.14 84.94 29.88Q83.52 28.63 81.2 28.63Q79.45 28.63 78.1 29.35Q76.76 30.06 76.4 31.85H71.65Q71.92 29.44 73.29 27.84Q74.65 26.25 76.72 25.45Q78.78 24.64 81.2 24.64Q86.03 24.64 88.65 27.06Q91.28 29.48 91.28 33.74V39.56Q91.28 41.26 91.48 42.02Q91.68 42.79 92.15 42.99Q92.62 43.19 93.43 43.19H93.65V47.4H92.57Q90.33 47.4 88.83 46.73Q87.33 46.06 86.75 44.04Q85.68 45.7 83.84 46.82Q82.05 47.94 79.36 47.94ZM80.34 44.08Q82.05 44.08 83.26 43.26Q84.47 42.43 85.2 41.06Q85.94 39.69 86.12 38.13Q85.14 37.86 83.79 37.59Q82.45 37.32 81.06 37.32Q78.69 37.32 77.48 38.31Q76.27 39.29 76.27 40.9Q76.27 42.29 77.34 43.19Q78.42 44.08 80.34 44.08Z M100.41 40.5 98.49 37.05 109.82 25.18H115.69ZM95.89 47.4V15.14H100.82V47.4ZM110.99 47.4 102.12 35.93 105.16 32.88 117.08 47.4Z M126.44 47.4Q124.38 47.4 122.95 46.91Q121.52 46.41 120.8 45.03Q120.08 43.64 120.08 40.99V29.35H116.27V25.18H120.08V19.49H125.01V25.18H130.97V29.35H125.01V40.32Q125.01 41.62 125.26 42.23Q125.5 42.83 126.15 43.01Q126.8 43.19 128.06 43.19H130.74V47.4Z"
        fill="currentColor"
      />
    </svg>
  );
}
