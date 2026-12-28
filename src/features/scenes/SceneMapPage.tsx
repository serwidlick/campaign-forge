import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { imageAsText } from "@/lib/markdown-image";
import { storage } from "@/lib/tauri";
import type { Element } from "@/lib/types";

import { SceneDialog } from "./SceneDialog";

// A linked page is GM reference material. Only a map navigation may edit
// the broadcast frame. Never load embedded resources from the page here.
export function SceneMapPage({ id, close }: { id: string; close: () => void }) {
  const [page, setPage] = useState<Element | null>();
  useEffect(() => {
    let current = true;
    void storage.readElement(id).then(
      (element) => {
        if (current) setPage(element.id === id ? element : null);
      },
      () => {
        if (current) setPage(null);
      },
    );
    return () => {
      current = false;
    };
  }, [id]);
  return (
    <SceneDialog title={page?.name || "Linked page"} close={close}>
      <p className="text-xs text-ink-400">
        GM only · This page stays off connected screens.
      </p>
      {page ? (
        <div className="chat-md break-words text-ink-200">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            skipHtml
            components={{
              a: ({ children }) => <span>{children}</span>,
              img: imageAsText,
            }}
          >
            {page.body.trim() || "Nothing written here yet."}
          </ReactMarkdown>
        </div>
      ) : page === null ? (
        <p role="alert">This page is unavailable.</p>
      ) : (
        <p role="status">Loading…</p>
      )}
    </SceneDialog>
  );
}
