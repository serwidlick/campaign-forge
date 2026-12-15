import {
  Suspense,
  use,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { Button } from "./Button";

// Load only when opened. A GM on the LAN can retry a failed import without
// reloading the workspace or discarding edits in another pane.
export function deferredPanel<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  renderExit?: (props: Props) => ReactNode,
) {
  let pending: Promise<ComponentType<Props> | null> | undefined;
  function start() {
    return (pending ??= load().catch((error) => {
      pending = undefined;
      console.error("Could not load panel", error);
      return null;
    }));
  }

  function Placeholder({ props, retry }: { props: Props; retry?: () => void }) {
    return (
      <div className="flex flex-wrap items-center gap-2 p-4 text-sm">
        {renderExit?.(props)}
        {retry ? (
          <>
            <span role="alert">Couldn’t load this view.</span>
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          </>
        ) : (
          <span role="status" className="text-ink-400">
            Loading…
          </span>
        )}
      </div>
    );
  }

  function Content({
    request,
    props,
    retry,
  }: {
    request: ReturnType<typeof start>;
    props: Props;
    retry: () => void;
  }) {
    const Panel = use(request);
    if (Panel) return <Panel {...props} />;
    return <Placeholder props={props} retry={retry} />;
  }

  return function DeferredPanel(props: Props) {
    const [request, setRequest] = useState(start);
    return (
      <Suspense fallback={<Placeholder props={props} />}>
        <Content
          request={request}
          props={props}
          retry={() => setRequest(start())}
        />
      </Suspense>
    );
  };
}
