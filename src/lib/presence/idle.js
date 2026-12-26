/**
 * Idle detection: calls `onChange(true)` after `timeout` without input, and
 * `onChange(false)` some seconds after the next input. Hidden tabs keep
 * counting, so a phone left locked becomes away. Only state changes are
 * reported.
 *
 * Coming back is always reported late, by a random 10 to 20 seconds, on
 * every device. Everyone at the table sees who is away: reported at once, a
 * phone picked up to press Pause would turn active on every screen just
 * before the pause appears. For the same reason a return waits while the
 * pause dialog is open (`holdReturns`), and a pause counts as input on every
 * device (`tableStirred`), so those who paused and those who only heard of
 * it come back, and go away again, alike.
 */

/** Five minutes without touching the device counts as away. */
export const IDLE_AFTER = 5 * 60_000;

/** The shortest and longest wait before a return is reported. */
export const RETURN_AFTER = [10_000, 20_000];

const INPUT = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];

const randomReturn = () =>
  RETURN_AFTER[0] + Math.random() * (RETURN_AFTER[1] - RETURN_AFTER[0]);

/** Every watch running on this page. */
const watches = new Set();
let held = false;

/** While on, nobody's return is reported. Released, it waits afresh. */
export function holdReturns(on) {
  if (held === on) return;
  held = on;
  for (const watch of watches) watch.held(on);
}

/** The table paused: every device counts as just used, whoever pressed. */
export function tableStirred() {
  for (const watch of watches) watch.stirred();
}

/** Starts watching; returns a function that stops. */
export function watchIdle({
  onChange,
  timeout = IDLE_AFTER,
  target = globalThis,
  returnDelay = randomReturn,
} = {}) {
  /** What the table has been told. */
  let idle = false;
  /** Input came since going idle, and is not reported yet. */
  let back = false;
  let timer = 0;
  let returning = 0;
  let lastArmed = 0;
  const comeBack = () => {
    clearTimeout(returning);
    back = true;
    if (held) return;
    returning = setTimeout(() => {
      idle = false;
      back = false;
      onChange?.(false);
    }, returnDelay());
  };
  const arm = () => {
    clearTimeout(timer);
    lastArmed = Date.now();
    timer = setTimeout(() => {
      clearTimeout(returning);
      back = false;
      if (idle) return;
      idle = true;
      onChange?.(true);
    }, timeout);
  };
  const input = () => {
    if (idle && !back) comeBack();
    // Pointer moves come in floods; re-arming once a second is plenty.
    if (Date.now() - lastArmed >= 1000) arm();
  };
  const visible = () => {
    if (globalThis.document?.visibilityState === "visible") input();
  };
  const watch = {
    held(on) {
      if (on) clearTimeout(returning);
      else if (back) comeBack();
    },
    stirred() {
      if (idle) comeBack();
      arm();
    },
  };
  watches.add(watch);
  for (const type of INPUT) {
    target.addEventListener?.(type, input, { capture: true, passive: true });
  }
  globalThis.document?.addEventListener?.("visibilitychange", visible);
  target.addEventListener?.("focus", input);
  arm();
  return () => {
    watches.delete(watch);
    clearTimeout(timer);
    clearTimeout(returning);
    for (const type of INPUT) {
      target.removeEventListener?.(type, input, { capture: true });
    }
    globalThis.document?.removeEventListener?.("visibilitychange", visible);
    target.removeEventListener?.("focus", input);
  };
}
