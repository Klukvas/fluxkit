import { cn, type IconProps } from "@fluxkit/ui";

/** The sidebar loads this drawing independently of the lazy report and its messages. */
export function ReportIcon({ className }: IconProps) {
  return (
    <svg
      className={cn("size-6 shrink-0", className)}
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 3v18h18M8 16v-5m5 5V5m5 11V8" />
    </svg>
  );
}
