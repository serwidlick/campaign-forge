import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import { openExternal } from "@/lib/platform";
import { elementIdFromHref } from "@/lib/types";

/**
 * A page's body, to read. Raw HTML shows as the text it is and a picture is
 * marked rather than fetched. Links to pages that are gone are text.
 */
export function PageMarkdown({
  body,
  exists,
  onOpen,
}: {
  body: string;
  exists: (id: string) => boolean;
  onOpen: (id: string, pane: boolean) => void;
}) {
  return (
    <div className="chat-md break-words text-[15px] text-ink-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // The default drops every scheme it does not know, cf:// included.
        urlTransform={(url) =>
          elementIdFromHref(url) ? url : defaultUrlTransform(url)
        }
        components={{
          img: ({ alt }) => (
            <span className="text-ink-500">
              {alt ? `[Picture: ${alt}]` : "[Picture]"}
            </span>
          ),
          a: ({ href, children }) => {
            const id = elementIdFromHref(href);
            if (id && exists(id)) {
              return (
                <button
                  type="button"
                  onClick={(e) => onOpen(id, e.ctrlKey || e.metaKey)}
                  title="Click to open · Ctrl+click to open beside"
                  className="element-chip"
                >
                  {children}
                </button>
              );
            }
            if (!href || !/^(https?|mailto):/i.test(href))
              return <span>{children}</span>;
            return (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  openExternal(href);
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}
