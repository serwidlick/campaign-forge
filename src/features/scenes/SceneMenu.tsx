import {
  useId,
  useRef,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

const items = (menu: HTMLElement) => [
  ...menu.querySelectorAll<HTMLButtonElement>(
    '[role="menuitem"]:not(:disabled)',
  ),
];

/**
 * A button that opens a short list of actions in the top layer, so no scroll
 * area can clip it. `safe` opens with focus on the list itself rather than its
 * first action: a second Enter can never run an emergency command.
 */
export function SceneMenu({
  label,
  trigger,
  className,
  title,
  disabled = false,
  safe = false,
  align = "end",
  children,
}: {
  label: string;
  trigger: ReactNode;
  className: string;
  title?: string;
  disabled?: boolean;
  safe?: boolean;
  align?: "start" | "end";
  children: ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  function position() {
    const button = anchor.current;
    const box = panel.current;
    if (!button || !box) return;
    const rect = button.getBoundingClientRect();
    const { innerWidth, innerHeight } = window;
    const below = innerHeight - rect.bottom;
    Object.assign(box.style, {
      left: align === "start" ? Math.max(8, rect.left) + "px" : "auto",
      right:
        align === "end" ? Math.max(8, innerWidth - rect.right) + "px" : "auto",
      maxWidth: innerWidth - 16 + "px",
    });
    if (below >= 160 || below >= rect.top)
      Object.assign(box.style, {
        top: rect.bottom + 4 + "px",
        bottom: "auto",
        maxHeight: below - 12 + "px",
      });
    else
      Object.assign(box.style, {
        top: "auto",
        bottom: innerHeight - rect.top + 4 + "px",
        maxHeight: rect.top - 12 + "px",
      });
  }
  // Once open it has a size: keep it inside the window on narrow screens.
  function clamp(box: HTMLElement) {
    const rect = box.getBoundingClientRect();
    const over = rect.right - (window.innerWidth - 8);
    if (over > 0)
      Object.assign(box.style, {
        left: Math.max(8, rect.left - over) + "px",
        right: "auto",
      });
    else if (rect.left < 8)
      Object.assign(box.style, { left: "8px", right: "auto" });
  }
  function move(event: KeyboardEvent<HTMLDivElement>) {
    // Keep editor shortcuts such as Ctrl+Z out of an open menu.
    event.stopPropagation();
    const list = items(event.currentTarget);
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = at < 0 ? 0 : (at + 1) % list.length;
        break;
      case "ArrowUp":
        next = at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = list.length - 1;
        break;
      case "Tab":
        event.currentTarget.hidePopover();
        return;
      default:
        return;
    }
    event.preventDefault();
    list[next]?.focus();
  }
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-label={label}
        aria-haspopup="menu"
        title={title ?? label}
        className={className}
        disabled={disabled}
        popoverTarget={id}
      >
        {trigger}
      </button>
      <div
        id={id}
        ref={panel}
        popover="auto"
        role="menu"
        aria-label={label}
        tabIndex={-1}
        onBeforeToggle={(event) => {
          if (event.newState === "open") position();
        }}
        onToggle={(event) => {
          if (event.newState !== "open") return;
          const menu = event.currentTarget;
          clamp(menu);
          // The browser can deliver toggle after the first arrow key.
          // Preserve the user's choice once focus has entered the menu.
          if (!safe && menu.contains(document.activeElement)) return;
          (safe ? menu : (items(menu)[0] ?? menu)).focus({
            preventScroll: true,
          });
        }}
        onKeyDown={move}
        className="fixed m-0 min-w-48 overflow-auto overscroll-contain rounded-lg border border-ink-700 bg-ink-900 p-1 text-[13px] text-ink-200 shadow-xl shadow-ink-950/60 outline-none"
      >
        {children}
      </div>
    </>
  );
}

const itemClass =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-ink-800 focus-visible:bg-ink-800 focus-visible:outline-none disabled:cursor-not-allowed disabled:text-ink-500 disabled:hover:bg-transparent";

/** Closes its menu, returning focus to the menu button, before acting. */
export function MenuItem({
  onClick,
  className = "",
  ...rest
}: ComponentPropsWithoutRef<"button">) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={itemClass + " " + className}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
        onClick?.(event);
      }}
      {...rest}
    />
  );
}

export function MenuNote({ children }: { children: ReactNode }) {
  return (
    <p className="px-2.5 pt-0.5 pb-1.5 text-xs text-ink-400">{children}</p>
  );
}
