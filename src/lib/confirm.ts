/**
 * Asks the user a yes-or-no question. Every confirmation goes through here.
 *
 * In the Tauri window the dialog plugin replaces `window.confirm` with one
 * that returns a promise, so an unawaited answer always reads as "yes". A
 * browser answers at once, and awaiting that is harmless.
 */
export async function confirmAction(message: string): Promise<boolean> {
  // eslint-disable-next-line no-restricted-properties
  return (await window.confirm(message)) === true;
}
