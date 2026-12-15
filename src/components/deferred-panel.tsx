import { Suspense, use, useState, type ComponentType } from "react";
import { Button } from "./Button";

// Load only when opened. A GM on the LAN can retry a failed import without
// reloading the workspace or discarding edits in another pane.
export function deferredPanel<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
) {
  let pending: Promise<ComponentType<Props> | null> | undefined;
  function start() {
    return (pending ??= load().catch((error) => {
      pending = undefined;
      console.error("Could not load panel", error);
      return null;
    }));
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
    return (
      <div role="alert" className="p-4 text-sm">
        Couldn’t load this view.{" "}
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }

  return function DeferredPanel(props: Props) {
    const [request, setRequest] = useState(start);
    return (
      <Suspense
        fallback={
          <div role="status" className="p-4 text-sm text-ink-400">
            Loading…
          </div>
        }
      >
        <Content
          request={request}
          props={props}
          retry={() => setRequest(start())}
        />
      </Suspense>
    );
  };
}
