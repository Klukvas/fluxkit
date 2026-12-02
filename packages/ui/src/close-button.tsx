import { cn } from "./cn";
import { IconButton, type IconButtonProps } from "./icon-button";
import { CloseIcon } from "./icons";

export type CloseButtonProps = Omit<IconButtonProps, "icon" | "variant" | "size">;

/** The icon-only dismiss control for overlays. */
export function CloseButton({ className, ...props }: CloseButtonProps) {
  return (
    <IconButton
      {...props}
      className={cn("shrink-0", className)}
      icon={<CloseIcon className="size-5" />}
      variant="ghost"
      size="md"
    />
  );
}
