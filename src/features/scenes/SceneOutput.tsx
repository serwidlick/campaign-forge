import {
  LoaderCircle,
  Monitor,
  MonitorOff,
  MousePointer2,
  Play,
  Radio,
  ScanEye,
  Square,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";

import { Button } from "@/components/Button";
import {
  displayLabel,
  hasLiveCopy,
  screenAudience,
  type PrepareLive,
  type ScreenReceipt,
} from "@/features/table/screen-controller";
import { errorMessage } from "@/lib/tauri";
import type { PagedScreenSource, ScreenSummary } from "@/lib/types";

import type { Library, Scene } from "./model";
import { useScenePreview } from "./use-scene-preview";
import { SceneAlert } from "./SceneAlert";
import { SceneDialog } from "./SceneDialog";
import { LiveCopies } from "./LiveCopies";
import { ScreenTargets } from "@/features/table/ScreenTargets";
import { SceneScreens } from "./screen-context";
import { title } from "./scene-style";

type Props = {
  scene: Scene;
  pageSource?: PagedScreenSource;
  library: Library;
  saved: boolean;
  liveOnly: boolean;
  liveBase?: Scene | null;
  liveOrigin?: Scene | null;
  onStatus: (ids: string[]) => void;
  onEditLive: PrepareLive;
  onConfirmed: (scene: Scene | null) => void;
  onSaveCopy: (scene: Scene) => Promise<boolean>;
};
type Receipt = ScreenReceipt & {
  scene: Scene;
  editing?: boolean;
};

function isCurrent(screen: ScreenSummary, base: Receipt) {
  return base.targets.some(
    (s) => s.target === screen.target && s.revision === screen.revision,
  );
}

type Connection = NonNullable<React.ContextType<typeof SceneScreens>>;

export function SceneMode() {
  const screen = useContext(SceneScreens);
  return screen ? (
    <Mode controller={screen.controller} />
  ) : (
    <span className={title}>Prepare</span>
  );
}

function Mode({ controller }: Pick<Connection, "controller">) {
  const live = useStore(controller.state, (s) => !!s.liveEdit);
  return live ? (
    <span className="flex items-center gap-1 rounded bg-red-500/15 px-2 py-1 text-xs font-semibold text-red-200">
      <Radio size={14} /> Live
    </span>
  ) : (
    <span className={title}>Prepare</span>
  );
}

export function SceneOutput(props: Props) {
  const connection = useContext(SceneScreens);
  return connection ? <Output {...props} {...connection} /> : null;
}

function Output({
  scene,
  pageSource,
  library,
  saved,
  liveOnly,
  liveBase,
  liveOrigin,
  onEditLive,
  onConfirmed,
  onSaveCopy,
  onStatus,
  controller,
  hosting,
  connect,
}: Props & Connection) {
  const {
    status,
    liveEdit,
    busy,
    uncertain,
    error,
    checkPreviousScreen,
    previousTargets,
  } = useStore(controller.state);
  const [opening, setOpening] = useState(false);
  const [liveError, setLiveError] = useState("");
  const actionTrigger = useRef<HTMLButtonElement | null>(null);
  const liveStatus = useRef<HTMLDivElement>(null);
  const { request, dismiss, frame, approved, pages, preparing, problem } =
    useScenePreview(controller, scene, library, pageSource);
  const [pending, setPending] = useState<Receipt | null>(null);
  const [base, setBase] = useState<Receipt | null>(null);

  const { screens, targets } = useMemo(() => screenAudience(status), [status]);
  const label =
    status?.target === 0 ? "all screens" : "Screen " + status?.target;
  const disabled = !!busy || uncertain || opening || !!preparing;
  const connected = !!status && hosting && targets.length > 0;
  const canSend = connected && targets.every((s) => s.dimensions);
  const failure = problem || liveError || error;
  const editing =
    base && liveBase === base.scene && base.epoch === status?.epoch;
  const stale =
    !liveEdit &&
    editing &&
    base.editing &&
    targets.some(
      (s) =>
        !s.failed &&
        base.targets.some((t) => t.target === s.target) &&
        !isCurrent(s, base),
    );
  const sizes = approved
    ? Array.from(
        new Set(targets.map((s) => s.dimensions?.join("/") ?? "")),
      ).filter(Boolean)
    : [];

  // A slow request can blur its disabled button before showModal runs.
  // Live replaces Edit live, so focus the new status when it succeeds.
  useLayoutEffect(() => {
    if (frame || disabled || !actionTrigger.current) return;
    if (document.activeElement === document.body)
      (liveStatus.current ?? actionTrigger.current).focus({
        preventScroll: true,
      });
    actionTrigger.current = null;
  }, [frame, disabled, failure, liveEdit?.origin]);

  useEffect(() => {
    onStatus(
      screens.flatMap((s) =>
        s.display === "showing" && s.sceneId ? [s.sceneId] : [],
      ),
    );
  }, [onStatus, screens]);

  // Only revisions actually painted on the requested TV(s) count as a live
  // copy. Keep typing into the current draft while earlier paints complete.
  useLayoutEffect(() => {
    if (!liveOrigin) return;
    const unsubscribe = controller.state.subscribe(
      ({ liveEdit, status }, previous) => {
        const prior = previous.status;
        if (
          prior &&
          status?.cancelledRevision === prior.revision &&
          prior.epoch === status.epoch &&
          prior.target === status.target
        ) {
          setBase((receipt) => {
            if (
              !receipt ||
              receipt.epoch !== prior.epoch ||
              !receipt.targets.every((t) =>
                prior.screens?.some(
                  (s) => s.target === t.target && s.revision === t.revision,
                ),
              )
            )
              return receipt;
            return {
              ...receipt,
              targets: receipt.targets.map(
                (t) => status.screens?.find((s) => s.target === t.target) ?? t,
              ),
            };
          });
        }
        if (
          !status ||
          !liveEdit ||
          liveEdit.origin !== liveOrigin ||
          previous.liveEdit?.confirmed === liveEdit.confirmed
        )
          return;
        const painted = screenAudience(status).targets;
        setBase({
          epoch: status.epoch,
          targets: painted,
          scene: liveEdit.confirmed,
          editing: true,
        });
        onConfirmed(liveEdit.confirmed);
      },
    );
    return () => {
      unsubscribe();
      controller.stopLive(liveOrigin);
    };
  }, [controller, liveOrigin, onConfirmed]);

  useEffect(() => {
    if (liveOrigin && liveEdit?.origin === liveOrigin)
      void controller.updateLive(liveOrigin, scene);
  }, [controller, liveEdit?.origin, liveOrigin, scene]);

  // Show usually returns before paint. Check the current status too, since
  // a fast receipt can arrive before the subscription is installed.
  useEffect(() => {
    if (!pending) return;
    const check = ({
      status,
      uncertain,
    }: ReturnType<typeof controller.state.getState>) => {
      if (!status?.screens || uncertain) return;
      const remaining = status.screens.filter(
        (s) => status.epoch === pending.epoch && isCurrent(s, pending),
      );
      const painted = remaining.find((s) => s.display === "showing");
      if (!painted && remaining.length) return;
      if (painted && scene === pending.scene) {
        setBase(painted.variant ? pending : null);
        onConfirmed(painted.variant ? pending.scene : null);
      }
      setPending(null);
    };
    const unsubscribe = controller.state.subscribe(check);
    check(controller.state.getState());
    return unsubscribe;
  }, [controller, pending, scene, onConfirmed]);

  useEffect(() => {
    if (!status || uncertain || pending || liveEdit) return;
    if (
      base &&
      liveOnly &&
      base.scene === liveBase &&
      !hasLiveCopy(status, base)
    ) {
      onConfirmed(null);
    }
  }, [
    status,
    pending,
    uncertain,
    liveOnly,
    liveBase,
    liveEdit,
    base,
    onConfirmed,
  ]);

  function review(trigger: HTMLButtonElement, asPages = false) {
    if (asPages && (!pageSource || !connected)) return;
    actionTrigger.current = trigger;
    setLiveError("");
    void request(connected && (asPages || canSend) ? status : null, asPages);
  }

  async function edit(trigger: HTMLButtonElement) {
    if (!status) return;
    actionTrigger.current = trigger;
    dismiss();
    setLiveError("");
    setOpening(true);
    try {
      const copy = await controller.startLive(
        status,
        onEditLive,
        liveOnly && base && base.scene === liveBase ? base : undefined,
      );
      if (copy)
        setBase({ epoch: status.epoch, targets, scene: copy, editing: true });
    } catch (err) {
      setLiveError(errorMessage(err));
    } finally {
      setOpening(false);
    }
  }

  async function show() {
    if (
      !status ||
      !approved ||
      !(pages ? connected : canSend) ||
      disabled ||
      stale ||
      controller.state.getState().preview !== approved
    )
      return;
    const next = await controller.run(status, { action: "show" });
    if (!next?.screens) return;
    if (pages) {
      // We deliberately replaced this picture. Retain the edit guard only
      // for other displays that still own a copy of the original scene.
      if (base && editing) {
        const remaining = next.screens.filter(
          (s) =>
            !targets.some((t) => t.target === s.target) &&
            (isCurrent(s, base) ||
              (s.variant && base.targets.some((t) => t.variant === s.variant))),
        );
        setBase(remaining.length ? { ...base, targets: remaining } : null);
        if (!remaining.length) onConfirmed(null);
      }
      return;
    }
    setPending({
      epoch: next.epoch,
      scene,
      editing:
        !!editing && !!base.editing && targets.some((s) => isCurrent(s, base)),
      targets: next.screens.filter((s) =>
        targets.some((t) => t.target === s.target),
      ),
    });
  }

  const single = status?.target ? targets[0] : undefined;
  const editable =
    canSend &&
    status.display === "showing" &&
    targets.every((s) => s.sceneId != null && s.display === "showing");
  const blank = status && screens.length > 0 && (
    <>
      {single && (
        <Button
          size="sm"
          variant="ghost"
          className="@max-[25rem]:px-1"
          aria-label={"Blank Screen " + single.target}
          onClick={() => void controller.blank(status, single.target)}
        >
          <MonitorOff size={14} className="@max-[25rem]:hidden" /> Blank
        </Button>
      )}
      {(!single || screens.length > 1) && (
        <Button
          size="sm"
          variant="ghost"
          className="@max-[25rem]:px-1"
          onClick={() => void controller.blank(status, 0)}
        >
          <MonitorOff size={14} className="@max-[25rem]:hidden" /> Blank all
        </Button>
      )}
    </>
  );
  const warning = stale && (
    <p role="alert" className="text-amber-200">
      The live picture changed. Reopen its live copy or save this version as a
      new scene before replacing it.
    </p>
  );
  return (
    <section
      aria-label="On screen"
      onBlur={({ target, relatedTarget }) => {
        // A status retry can temporarily disable the focused control.
        if (
          !relatedTarget &&
          target instanceof HTMLButtonElement &&
          target.disabled
        )
          actionTrigger.current ??= target;
      }}
      className="relative flex max-h-[45%] min-h-0 shrink-0 flex-col border-t border-ink-700 bg-ink-900 text-xs text-ink-200"
    >
      <div className="flex flex-col gap-2 overflow-auto px-3">
        {/* Reserve the same destination and action rows through pairing,
          selection and retries so the canvas above keeps its dimensions. */}
        <div className="grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-1 py-1 @min-[56rem]:grid-cols-[minmax(0,1fr)_auto]">
          {liveEdit ? (
            <div
              ref={liveStatus}
              tabIndex={-1}
              role="status"
              className="flex min-h-14 min-w-0 flex-wrap content-center items-center gap-x-3 gap-y-1"
            >
              <span className="flex shrink-0 items-center gap-2 font-semibold text-red-200">
                <Radio size={16} /> Live on {label}
              </span>
              <span className="flex items-center gap-1.5 text-ink-200">
                <span
                  aria-hidden="true"
                  className={
                    "size-1.5 shrink-0 rounded-full " +
                    (busy === "updateLive" ? "bg-amber-300" : "bg-green-300")
                  }
                />
                Visible edits go straight to the screen.
              </span>
            </div>
          ) : hosting && status && status.screens ? (
            <div className="grid min-h-14 min-w-0 items-center">
              <ScreenTargets
                compact
                controller={controller}
                connect={connect}
                disabled={disabled}
              />
            </div>
          ) : (
            <div className="flex min-h-14 min-w-0 items-center gap-3">
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0 border border-ink-700"
                onClick={connect}
                disabled={hosting && !status}
              >
                <Monitor size={15} />{" "}
                {hosting && !status ? "Checking screens…" : "Connect a screen"}
              </Button>
            </div>
          )}
          <div
            className={
              "flex min-w-0 flex-wrap content-center items-center justify-end gap-1 @max-[20rem]:gap-x-0 " +
              (pageSource
                ? "@min-[56rem]:min-w-[36rem]"
                : "@min-[56rem]:min-w-[27rem]")
            }
          >
            <div className="flex min-h-6 w-full items-center justify-end gap-1 @min-[38rem]:contents">
              {uncertain && (
                <span
                  role="alert"
                  className={
                    screens.length && !liveEdit ? "sr-only" : "text-amber-200"
                  }
                >
                  Cannot confirm the screen status. Retrying…
                </span>
              )}
              {!uncertain && !connected && (
                <span className="text-ink-400">
                  {screens.length
                    ? "Select a screen to present."
                    : "Prepare privately or pair a TV to present."}
                </span>
              )}
              {connected && !canSend && (
                <span
                  className="text-amber-200"
                  title="Use one handout or a single text clue of up to 2,000 characters. Reconnect the selected screens to show pictures."
                >
                  Text only
                  <span className={pageSource ? "sr-only" : undefined}>
                    {" "}
                    · reconnect for pictures
                  </span>
                </span>
              )}
              {!liveEdit && pageSource && connected && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  aria-busy={preparing === "pages"}
                  onClick={(event) => review(event.currentTarget, true)}
                >
                  {preparing === "pages" ? (
                    <LoaderCircle
                      size={14}
                      className="motion-safe:animate-spin"
                    />
                  ) : (
                    <ScanEye size={14} />
                  )}
                  Preview as pages
                </Button>
              )}
              {!liveEdit && editable && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-busy={opening}
                  title={"Start broadcasting visible edits to " + label}
                  onClick={(event) => void edit(event.currentTarget)}
                >
                  {opening ? (
                    <LoaderCircle
                      size={14}
                      className="motion-safe:animate-spin"
                    />
                  ) : (
                    <Radio size={14} />
                  )}{" "}
                  Edit live
                </Button>
              )}
              {liveEdit && (
                <Button
                  size="sm"
                  variant={liveEdit.pointer ? "primary" : "ghost"}
                  className="min-w-30 justify-center"
                  aria-pressed={liveEdit.pointer}
                  aria-label="Show pointer"
                  title={"Show your pointer over the scene on " + label}
                  onClick={controller.togglePointer}
                >
                  <MousePointer2 size={14} />
                  {liveEdit.pointer ? "Pointer on" : "Show pointer"}
                </Button>
              )}
            </div>
            {blank}
            {liveEdit ? (
              <Button
                size="sm"
                variant="ghost"
                className="ml-1 min-w-42 justify-center text-red-200 ring-1 ring-red-400/50 ring-inset"
                onClick={() => controller.stopLive()}
              >
                <Square size={13} /> Stop live
              </Button>
            ) : (
              <Button
                className="ml-1 min-w-42 justify-center"
                size="sm"
                variant={canSend ? "primary" : "ghost"}
                aria-busy={preparing === "preview"}
                disabled={disabled || !scene.items.some((i) => !i.hidden)}
                onClick={(event) => review(event.currentTarget)}
              >
                {preparing === "preview" ? (
                  <LoaderCircle
                    size={15}
                    className="motion-safe:animate-spin"
                  />
                ) : (
                  <ScanEye size={15} />
                )}
                {canSend ? "Preview for " + label : "Private preview"}
              </Button>
            )}
          </div>
        </div>
        {!frame && warning}
      </div>
      {!frame && (checkPreviousScreen || failure) && (
        <div className="absolute right-3 bottom-full z-10 mb-2 flex max-h-[40dvh] max-w-[min(28rem,calc(100%-1.5rem))] flex-col items-end gap-2 overflow-auto overscroll-contain">
          {checkPreviousScreen && (
            <p
              role="alert"
              className="rounded-lg border border-amber-400/40 bg-ink-900 p-3 text-amber-200"
            >
              Check {previousTargets.map((t) => "Screen " + t).join(", ")}. The
              previous TV may still show the last frame.
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  controller.state.setState({ checkPreviousScreen: false })
                }
              >
                Dismiss
              </Button>
            </p>
          )}
          {failure && (
            <SceneAlert
              inline
              message={failure}
              dismiss={() =>
                problem
                  ? dismiss()
                  : liveError
                    ? setLiveError("")
                    : controller.state.setState({ error: null })
              }
            />
          )}
        </div>
      )}
      {frame && (frame.data || pages) && (
        <SceneDialog
          wide
          title={approved ? "Private preview for " + label : "Private preview"}
          close={dismiss}
        >
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-[3_1_30rem] space-y-3">
              {pages ? (
                <article
                  aria-label={
                    pages.source.message ? "Public text" : "Public handout"
                  }
                  tabIndex={0}
                  className="max-h-[55dvh] overflow-auto rounded-lg bg-ink-950 p-5 break-words text-ink-100"
                >
                  {!pages.source.message && (
                    <h3 className="mb-3 font-serif text-2xl">{pages.title}</h3>
                  )}
                  <p className="whitespace-pre-wrap text-base leading-relaxed">
                    {pages.text}
                  </p>
                </article>
              ) : (
                (approved ? sizes : [scene.canvas.join("/")]).map((size) => (
                  <figure key={size}>
                    <img
                      className="mx-auto w-full rounded bg-black object-contain"
                      style={{
                        aspectRatio: size,
                        maxHeight: "55dvh",
                        maxWidth: "calc(55dvh * " + size + ")",
                      }}
                      src={"data:image/png;base64," + frame.data}
                      alt={"Public frame at " + size}
                    />
                    {approved && sizes.length > 1 && (
                      <figcaption className="mt-1 text-center text-xs text-ink-300">
                        {targets
                          .filter((s) => s.dimensions?.join("/") === size)
                          .map((s) => "Screen " + s.target)
                          .join(", ")}
                      </figcaption>
                    )}
                  </figure>
                ))
              )}
            </div>
            <div className="min-w-0 flex-[1_1_14rem] space-y-3">
              <h3 className="break-words font-medium text-ink-100">
                {pages
                  ? pages.source.message
                    ? "Paged text"
                    : "Paged handout"
                  : scene.name || "Untitled scene"}
              </h3>
              {approved ? (
                <>
                  <p className="text-xs text-ink-300">Currently on screen</p>
                  {targets.map((s) => (
                    <div
                      key={s.target}
                      className="flex items-center gap-2 rounded-lg bg-ink-950 p-2"
                    >
                      {approved.current?.[s.target] &&
                        s.display === "showing" && (
                          <img
                            className="h-14 w-20 bg-black object-contain"
                            src={
                              "data:image/png;base64," +
                              approved.current[s.target]
                            }
                            alt={"Confirmed picture on Screen " + s.target}
                          />
                        )}
                      <span className="min-w-0 text-xs">
                        <b>Screen {s.target}</b>
                        <span className="mt-1 block break-words text-ink-300">
                          {(s.display === "showing" && s.title) ||
                            displayLabel(s)}
                        </span>
                      </span>
                    </div>
                  ))}
                  {!saved && !pages && (
                    <p className="text-xs text-amber-200">
                      Unsaved changes stay live only.
                    </p>
                  )}
                </>
              ) : (
                <p>
                  This is what players would see. Connect and select a screen to
                  present.
                </p>
              )}
              {frame.wholeBody && (
                <p className="text-amber-200">
                  A handout has no Players know heading. Its whole body is
                  visible.
                </p>
              )}
              {approved && status && (
                <LiveCopies
                  key={approved.proof}
                  status={status}
                  controller={controller}
                  disabled={disabled}
                  saveCopy={onSaveCopy}
                />
              )}
              {warning}
              {error && (
                <p role="alert" className="text-red-300">
                  {error}
                </p>
              )}
            </div>
          </div>
          <footer className="sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 bg-ink-900 px-5 py-3">
            {blank}
            <span className="flex-1" />
            <Button variant="ghost" onClick={dismiss}>
              Back to scene
            </Button>
            {approved ? (
              <Button
                disabled={disabled || !!stale}
                onClick={() => void show()}
              >
                <Play size={15} />
                {!pages && editing && targets.every((s) => isCurrent(s, base))
                  ? "Update"
                  : "Show"}{" "}
                on {label}
              </Button>
            ) : (
              !screens.length && (
                <Button
                  disabled={disabled}
                  onClick={() => {
                    dismiss();
                    connect();
                  }}
                >
                  Connect a screen
                </Button>
              )
            )}
          </footer>
        </SceneDialog>
      )}
    </section>
  );
}
