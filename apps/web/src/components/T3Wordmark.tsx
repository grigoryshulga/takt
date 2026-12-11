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
      viewBox="6 12 135 38"
      xmlns="http://www.w3.org/2000/svg"
    >
      <g transform="translate(2, 9.6) scale(0.7)">
        <path d="M8 8 H24 L40 24 V56 H32 L24 48 V24 H8 Z" fill="currentColor" />
        <path className={cn("fill-brand-accent", accentClassName)} d="M32 8 H48 L56 16 V24 H48 Z" />
      </g>
      <path
        d="M60.8 47.02V18.96H51.13V14.02H76.54V18.96H66.92V47.02Z M80.64 47.58Q78 47.58 76.09 46.64Q74.18 45.7 73.19 44.09Q72.2 42.49 72.2 40.56Q72.2 36.88 74.84 34.88Q77.48 32.87 81.77 32.87Q83.8 32.87 85.26 33.16Q86.72 33.44 87.67 33.77V32.64Q87.67 30.18 86.28 29.05Q84.89 27.92 82.67 27.92Q81.11 27.92 79.89 28.56Q78.66 29.2 78.33 30.8H72.53Q72.82 28.3 74.23 26.58Q75.65 24.86 77.84 23.96Q80.03 23.07 82.67 23.07Q87.9 23.07 90.85 25.56Q93.8 28.06 93.8 32.64V37.92Q93.8 39.71 94.01 40.56Q94.22 41.41 94.69 41.64Q95.16 41.88 95.96 41.88H96.15V47.02H94.83Q92.33 47.02 90.68 46.36Q89.03 45.7 88.28 43.76Q87.1 45.41 85.17 46.5Q83.24 47.58 80.64 47.58ZM82.01 42.91Q83.52 42.91 84.58 42.23Q85.64 41.55 86.35 40.34Q87.05 39.14 87.34 37.73Q86.35 37.45 85.05 37.19Q83.75 36.93 82.43 36.93Q80.6 36.93 79.49 37.75Q78.38 38.58 78.38 40.04Q78.38 41.31 79.35 42.11Q80.31 42.91 82.01 42.91Z M105.2 40.37 102.42 36.64 114.07 23.63H121.23ZM99.45 47.02V13.07H105.58V47.02ZM115.34 47.02 106.34 35.37 110.06 31.69 122.84 47.02Z M134.57 47.02Q132.22 47.02 130.59 46.47Q128.96 45.93 128.16 44.35Q127.36 42.77 127.36 39.8V28.77H123.35V23.63H127.36V17.36H133.49V23.63H139.38V28.77H133.49V39.05Q133.49 40.23 133.73 40.82Q133.96 41.41 134.62 41.59Q135.28 41.78 136.41 41.78H139.24V47.02Z"
        fill="currentColor"
      />
    </svg>
  );
}
