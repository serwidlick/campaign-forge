/**
 * Remembers where the GM was typing, so closing the box puts them back at
 * the same place in the same field.
 */
export function keepFocus(): () => boolean {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || field === document.body)
    return () => false;
  const input =
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? field
      : null;
  const start = input?.selectionStart ?? null;
  const end = input?.selectionEnd ?? null;
  const selection = input ? null : window.getSelection();
  const range =
    selection?.rangeCount && field.contains(selection.anchorNode)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  return () => {
    if (!field.isConnected) return false;
    field.focus({ preventScroll: true });
    if (input && start !== null) input.setSelectionRange(start, end);
    if (range?.startContainer.isConnected && range.endContainer.isConnected) {
      const current = window.getSelection();
      current?.removeAllRanges();
      current?.addRange(range);
    }
    return document.activeElement === field;
  };
}
