import type { HTMLAttributes } from "react";
import { cn } from "./cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-card border-frame border-border-card bg-muted p-4 shadow-card",
        className,
      )}
      {...props}
    />
  );
}
