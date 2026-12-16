import { useState } from "react";
import { Button } from "@/components/Button";
import { PlayerDisplay } from "@/features/table/PlayerDisplay";
import type { ScreenSource, ScreenSummary } from "@/lib/types";

type Content = { title: string; text: string; source: ScreenSource };

// Keep all approved text available for review. A GM may additionally try
// pagination at the exact receiver size without changing the current page.
export function PreviewPages({
  pages,
  targets,
}: {
  pages: Content;
  targets: ScreenSummary[];
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<number>();
  const screens = targets.filter((s) => s.dimensions);
  const selected = screens.find((s) => s.target === target) ?? screens[0];
  return (
    <>
      <article
        aria-label={pages.source.message ? "Public text" : "Public handout"}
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
      {selected?.dimensions && (
        <details
          className="text-sm text-ink-200"
          onToggle={(e) => setOpen(e.currentTarget.open)}
        >
          <summary className="cursor-pointer">Preview page layout</summary>
          {open && (
            <>
              {screens.length > 1 && (
                <select
                  className="my-2 rounded bg-ink-950 p-2"
                  aria-label="Preview display size"
                  value={selected.target}
                  onChange={(e) => setTarget(+e.target.value)}
                >
                  {screens.map((s) => (
                    <option key={s.target} value={s.target}>
                      Screen {s.target} ({s.dimensions?.join("×")})
                    </option>
                  ))}
                </select>
              )}
              <PageDisplay
                key={selected.target + "-" + selected.dimensions.join("x")}
                pages={pages}
                dimensions={selected.dimensions}
              />
            </>
          )}
        </details>
      )}
    </>
  );
}

function PageDisplay({
  pages,
  dimensions,
}: {
  pages: Content;
  dimensions: [number, number];
}) {
  const [page, setPage] = useState(1);
  const [count, setCount] = useState(1);
  const ratio = dimensions.join("/");
  return (
    <>
      <div
        className="relative mx-auto mt-2 w-full overflow-hidden rounded"
        style={{ aspectRatio: ratio, maxWidth: "calc(45dvh * " + ratio + ")" }}
      >
        <PlayerDisplay
          dimensions={dimensions}
          title="Private page layout"
          output={{
            state: "present",
            revision: page,
            text: pages.text,
            title: pages.title,
            message: !!pages.source.message,
            page,
          }}
          onPages={setCount}
        />
      </div>
      {count > 1 && (
        <div className="mt-2 flex items-center justify-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous page
          </Button>
          <span>
            Page {page} of {count}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={page >= count}
            onClick={() => setPage(page + 1)}
          >
            Next page
          </Button>
        </div>
      )}
    </>
  );
}
