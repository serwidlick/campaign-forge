import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import markup from "../../../src-tauri/web/screen.html?raw";
import { createDisplayMarks } from "../../../src-tauri/web/screen-display.js";
import {
  observeDisplay,
  type DisplayOptions,
  type DisplayBounds,
  type DisplayOutput,
} from "../../../src-tauri/web/screen-observer.js";
import type { ToolFeedback } from "./live-pointer";

export type {
  DisplayBounds,
  DisplayOutput,
  DisplayReader,
  DisplayStatus,
} from "../../../src-tauri/web/screen-observer.js";

// Only the local TV document and styles enter srcDoc. All content is supplied
// as data after load. The adapter never starts or pairs a receiver.
const displayPage = markup.replace(
  /<!-- receiver-controls -->[\s\S]*?<!-- \/receiver-controls -->/g,
  "",
);
const marksPage = displayPage.replace(
  "</head>",
  "<style>:root,main{background:transparent}</style></head>",
);

type Props = Omit<DisplayOptions, "status"> & {
  output?: DisplayOutput;
  dimensions: readonly [number, number];
  title?: string;
  feedback?: ToolFeedback;
  onStatus?: DisplayOptions["status"];
};

export function PlayerDisplay({
  dimensions: [width, height],
  title = "Player display",
  read,
  now,
  output,
  onStatus,
  onPages,
  onVisualFailure,
  localVideo,
  feedback,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const display = useRef<ReturnType<typeof observeDisplay>>(undefined);
  const report = useEffectEvent<DisplayOptions["status"]>(
    (state, bounds, current) => onStatus?.(state, bounds, current),
  );
  const asset = useEffectEvent<NonNullable<Props["read"]>>((...args) => {
    if (!read) return Promise.reject(new Error("No approved resource"));
    return read(...args);
  });
  const time = useEffectEvent(() => now?.());
  const pages = useEffectEvent((count: number) => onPages?.(count));
  const trialFailed = useEffectEvent((seq: number) => onVisualFailure?.(seq));
  const rehearsal = !!onVisualFailure;

  useLayoutEffect(() => {
    if (!loaded) return;
    const frame = iframe.current;
    const view = frame?.contentWindow;
    const parent = box.current;
    if (!view || !parent || !frame) return;
    let previous: string | undefined;
    function status(
      ...[state, bounds, current]: Parameters<DisplayOptions["status"]>
    ) {
      // Return the exact fitted scene bounds in the parent's CSS coordinates
      // so map gestures and tools ignore both sets of letterbox bars.
      const rect = frame!.getBoundingClientRect();
      const origin = parent!.getBoundingClientRect();
      const scale = rect.width / width;
      const fit: DisplayBounds | undefined = bounds && {
        width: bounds.width * scale,
        height: bounds.height * scale,
        left: rect.left - origin.left + bounds.left * scale,
        top: rect.top - origin.top + bounds.top * scale,
      };
      const key = JSON.stringify([
        state,
        fit,
        current?.revision,
        current?.frame,
      ]);
      if (key !== previous) {
        previous = key;
        report(state, fit, current);
      }
    }
    const surface = observeDisplay(view, {
      read: asset,
      now: time,
      localVideo,
      onPages: pages,
      onVisualFailure: rehearsal ? trialFailed : undefined,
      status,
    });
    display.current = surface;
    function resize() {
      const rect = parent!.getBoundingClientRect();
      const scale = Math.min(rect.width / width, rect.height / height);
      frame!.style.transform = "translate(-50%, -50%) scale(" + scale + ")";
      surface.resize();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(parent);
    resize();
    return () => {
      observer.disconnect();
      surface.dispose();
      display.current = undefined;
    };
  }, [loaded, width, height, localVideo, rehearsal]);

  useLayoutEffect(() => {
    display.current?.update(output, feedback);
  }, [output, feedback, loaded, width, height, localVideo, rehearsal]);

  return (
    <div
      ref={box}
      className="pointer-events-none absolute inset-0 overflow-hidden bg-black"
      role="img"
      aria-label={title}
    >
      <iframe
        title={title}
        srcDoc={displayPage}
        tabIndex={-1}
        aria-hidden
        className="absolute left-1/2 top-1/2 origin-center border-0"
        style={{ width, height, maxWidth: "none", maxHeight: "none" }}
        ref={iframe}
        onLoad={() => setLoaded(true)}
      />
    </div>
  );
}

// The editor supplies the picture itself. Its temporary marks still use the
// receiver's exact drawing code, expiry rules and reduced motion handling.
export function PlayerMarks({ feedback }: { feedback?: ToolFeedback }) {
  const [view, setView] = useState<Window>();
  const renderer = useRef<ReturnType<typeof createDisplayMarks>>(undefined);
  useLayoutEffect(() => {
    if (!view) return;
    const marks = createDisplayMarks(view);
    renderer.current = marks;
    view.addEventListener("resize", marks.resize);
    return () => {
      view.removeEventListener("resize", marks.resize);
      marks.clear();
      renderer.current = undefined;
    };
  }, [view]);
  useLayoutEffect(() => {
    if (!view) return;
    if (feedback) renderer.current?.receive(feedback, view.performance.now());
    else renderer.current?.clear();
  }, [view, feedback]);
  return (
    <iframe
      title="Live marks"
      srcDoc={marksPage}
      tabIndex={-1}
      aria-hidden
      onLoad={(event) =>
        setView(event.currentTarget.contentWindow ?? undefined)
      }
      className="pointer-events-none absolute inset-0 z-20 size-full border-0"
    />
  );
}
