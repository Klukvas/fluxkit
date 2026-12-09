const CONTROL_TAGS =
  /^(A|AREA|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY|IFRAME|OBJECT|EMBED|AUDIO|VIDEO|DIALOG)$/;
const CONTAINER_ROLES = /^(main|region|group|generic|presentation|none)$/;

/**
 * Safari can focus a non-interactive ancestor instead of a pressed button/link.
 * Only that region's ancestors count as lost focus; another control or dialog keeps it.
 * Callers still decide whether the change warrants recovery (for example, a local removal).
 */
export function isFocusLost(region: Element | null): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  if (
    region === null ||
    !(active instanceof HTMLElement) ||
    !active.contains(region) ||
    active.tabIndex >= 0 ||
    active.isContentEditable ||
    CONTROL_TAGS.test(active.tagName)
  ) {
    return false;
  }
  const role = active.getAttribute("role");
  return role === null || CONTAINER_ROLES.test(role);
}
