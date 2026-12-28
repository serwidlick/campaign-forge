import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { SceneDialog } from "@/features/scenes/SceneDialog";
import { imageAsText } from "@/lib/markdown-image";
import { isTv, openExternal } from "@/lib/platform";

import changelog from "../../../CHANGELOG.md?raw";
import {
  parseChangelog,
  parseUpdateNotes,
  withUpdate,
  type Release,
} from "./changelog";

const RELEASES = parseChangelog(changelog);

/**
 * What changed in each version, from the changelog this build was made with,
 * so it needs no network. An update that is on offer brings its own notes.
 */
export function WhatsNew({
  update,
  close,
}: {
  update?: { version: string; notes: string };
  close: () => void;
}) {
  const [installed, setInstalled] = useState<string | null>(null);
  useEffect(() => {
    getVersion()
      .then(setInstalled)
      .catch(() => setInstalled(null));
  }, []);

  const releases = withUpdate(
    RELEASES,
    update ? parseUpdateNotes(update.version, update.notes) : null,
  );
  return (
    <SceneDialog title="What’s new" close={close} width="w-[min(92vw,44rem)]">
      <div className="divide-y divide-ink-800">
        {releases.map((release) => (
          <ReleaseNotes
            key={release.version}
            release={release}
            label={
              release.version === update?.version
                ? "Ready to install"
                : release.version === installed
                  ? "Installed"
                  : null
            }
          />
        ))}
      </div>
    </SceneDialog>
  );
}

function ReleaseNotes({
  release,
  label,
}: {
  release: Release;
  label: string | null;
}) {
  return (
    <section
      aria-label={`Version ${release.version}`}
      className="py-5 first:pt-0 last:pb-0"
    >
      <h3 className="mb-2 flex flex-wrap items-baseline gap-x-3 text-lg font-semibold text-ink-100">
        {release.version}
        {release.date && (
          <time
            dateTime={release.date}
            className="text-xs font-normal text-ink-400"
          >
            {longDate(release.date)}
          </time>
        )}
        {label && (
          <span className="text-xs font-normal text-ember-300">{label}</span>
        )}
      </h3>
      <Notes text={release.users} />
      {release.developers && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs text-ink-400 hover:text-ember-300">
            For developers
          </summary>
          <div className="mt-2">
            <Notes text={release.developers} />
          </div>
        </details>
      )}
    </section>
  );
}

function Notes({ text }: { text: string }) {
  return (
    <div className="chat-md break-words text-ink-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // The version is the heading above these.
          h3: ({ children }) => (
            <h4 className="mt-3 mb-1 font-semibold text-ink-100">{children}</h4>
          ),
          // An update's notes come from outside the app: load no pictures.
          img: imageAsText,
          // A TV seldom has a browser to open a link in.
          a: ({ href, children }) =>
            !isTv && href && /^https:/i.test(href) ? (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault();
                  openExternal(href);
                }}
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** Read as a calendar day, so no time zone moves it to the day before. */
function longDate(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    dateStyle: "long",
  });
}
