/**
 * The `ref` of the field a sheet opens on. React's `autoFocus` comes too
 * early, while the dialog is still closed, and leaves no attribute for the
 * browser to go by: it would focus the first button.
 */
export function firstField(field: HTMLElement | null) {
  field?.setAttribute("autofocus", "");
}
