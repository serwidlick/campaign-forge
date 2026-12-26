import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
} from "react-markdown";
import remarkGfm from "remark-gfm";

import { openExternal } from "@/lib/platform";
import { elementIdFromHref } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { chainText, diceText, gapText, type TableRoll } from "./roll-table";

/** What came up, with every table it led to. */
export function RollResult({
  roll,
  chain,
}: {
  roll: TableRoll;
  chain?: boolean;
}) {
  const rolledOn = roll.next.some((n) => "roll" in n);
  return (
    <div className="space-y-1.5">
      {chain && rolledOn && (
        <p className="text-xs text-ink-400">{chainText(roll)}</p>
      )}
      <div className="flex items-baseline gap-3">
        <span className="shrink-0 font-serif text-3xl font-semibold text-ember-200">
          {roll.came}
        </span>
        <div className="min-w-0 space-y-1 text-[15px] text-ink-100">
          <p className="text-xs text-ink-500">
            {roll.name}
            {roll.row !== null &&
              roll.came !== `row ${roll.row}` &&
              ` · row ${roll.row}`}
          </p>
          {roll.row === null && <p>{gapText(roll)}</p>}
          {roll.cells.map((cell, i) => (
            <div key={i} className="chat-md break-words">
              {roll.cells.length > 1 && cell.header && (
                <span className="text-xs text-ink-500">{cell.header}: </span>
              )}
              <InlineMarkdown>{cell.markdown}</InlineMarkdown>
            </div>
          ))}
          {roll.dice.length > 0 && (
            <p className="text-xs text-ink-500">
              {roll.dice.map(diceText).join(" · ")}
            </p>
          )}
        </div>
      </div>
      {roll.next.length > 0 && (
        <ul className="ml-2 space-y-2 border-l border-ink-700 pl-4">
          {roll.next.map((n, i) => (
            <li key={i}>
              {"roll" in n ? (
                <RollResult roll={n.roll} />
              ) : (
                <p className="text-xs text-amber-100">
                  {n.label}: {n.stopped}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const Unwrapped = ({ children }: { children?: React.ReactNode }) => (
  <>{children}</>
);

const INLINE: Components = {
  table: Unwrapped,
  thead: () => null,
  tbody: Unwrapped,
  tr: Unwrapped,
  td: Unwrapped,
  a: PageLink,
  // A picture could be fetched from anywhere. Its description is enough.
  img: ({ alt }) => <span>{alt || "picture"}</span>,
};

/**
 * Renders one cell. It stays inside a table while it is parsed, so a result
 * such as `1. A knock` is not mistaken for a list or a heading.
 */
function InlineMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      // The default drops links between pages along with unsafe schemes.
      urlTransform={(url) =>
        elementIdFromHref(url) ? url : defaultUrlTransform(url)
      }
      components={INLINE}
    >
      {`| |\n| --- |\n| ${children.replace(/\|/g, "\\|")} |`}
    </ReactMarkdown>
  );
}

function PageLink({
  href,
  children,
}: {
  href?: string;
  children?: React.ReactNode;
}) {
  const navigate = useCampaignStore((s) => s.navigate);
  const id = elementIdFromHref(href);
  if (id)
    return (
      <button
        type="button"
        onClick={(e) => void navigate(id, { pane: e.ctrlKey || e.metaKey })}
        title="Click to open here · Ctrl+click to open beside"
        className="element-chip"
      >
        {children}
      </button>
    );
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (href) openExternal(href);
      }}
    >
      {children}
    </a>
  );
}
