import {
  BookUp,
  FileUp,
  FolderInput,
  History,
  PackageOpen,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useState } from "react";

import { MenuItem, MenuNote, SceneMenu } from "@/features/scenes/SceneMenu";
import { canManageMedia, vaultImport } from "@/lib/tauri";
import type { ImportHistory } from "@/lib/types";
import { isWorking, useVaultImportStore } from "@/stores/batch-import-store";
import { usePackStore } from "@/stores/pack-store";

export type ImportView = "import" | "vault" | "pack" | "export";

const buttonClass = (active: boolean) =>
  `relative rounded-md p-1.5 transition-colors ${
    active
      ? "bg-ember-500/25 text-ember-200"
      : "text-ink-400 hover:bg-ink-800 hover:text-ink-200"
  }`;

/** What can be imported, and what already was. */
export function ImportMenu({
  active,
  onOpen,
  onClose,
}: {
  active: ImportView | null;
  onOpen: (view: ImportView) => void;
  onClose: () => void;
}) {
  const stage = useVaultImportStore((s) => s.stage);
  const showReport = useVaultImportStore((s) => s.showReport);
  // A vault is read by the computer that holds the campaign.
  const host = canManageMedia();
  const [history, setHistory] = useState<ImportHistory | null>(null);
  const finished = stage === "done";
  useEffect(() => {
    if (!host) return;
    let current = true;
    vaultImport
      .history()
      .then((found) => current && setHistory(found))
      .catch(() => current && setHistory(null));
    return () => {
      current = false;
    };
  }, [host, finished]);

  if (!host)
    return (
      <button
        type="button"
        onClick={() => (active ? onClose() : onOpen("import"))}
        title="Import a PDF and build elements from it"
        aria-label="Import a PDF"
        aria-pressed={active === "import"}
        className={buttonClass(active === "import")}
      >
        <FileUp size={14} />
      </button>
    );

  const interrupted = (history?.interrupted.length ?? 0) > 0;
  return (
    <SceneMenu
      label="Import"
      title={
        interrupted
          ? "Import (an earlier import needs attention)"
          : "Import a PDF, a vault or an adventure pack"
      }
      className={buttonClass(active !== null)}
      trigger={
        <>
          <FileUp size={14} />
          {interrupted && (
            <span
              aria-hidden
              className="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-amber-400"
            />
          )}
        </>
      }
    >
      <MenuItem onClick={() => onOpen("import")}>
        <FileUp size={14} /> PDF or text
      </MenuItem>
      <MenuItem onClick={() => onOpen("vault")}>
        <FolderInput size={14} /> Obsidian vault or Markdown folder
      </MenuItem>
      <MenuItem onClick={() => onOpen("pack")}>
        <PackageOpen size={14} /> Adventure pack
      </MenuItem>
      <MenuItem
        onClick={() => {
          usePackStore.getState().begin([]);
          onOpen("export");
        }}
      >
        <BookUp size={14} /> Make an adventure pack
      </MenuItem>
      {interrupted && (
        <MenuItem onClick={() => onOpen("vault")}>
          <TriangleAlert size={14} className="text-amber-400" /> An import
          stopped partway
        </MenuItem>
      )}
      {history && history.imports.length > 0 && (
        <>
          <MenuNote>Earlier imports</MenuNote>
          {history.imports.slice(0, 5).map((past) => (
            <MenuItem
              key={past.id}
              disabled={isWorking(stage) || stage === "review"}
              onClick={() => {
                void showReport(past.id);
                onOpen("vault");
              }}
            >
              <History size={14} className="shrink-0" />
              <span className="truncate">{past.name}</span>
              <span className="ml-auto pl-3 text-xs text-ink-400">
                {new Date(
                  past.updatedAt ?? past.importedAt,
                ).toLocaleDateString()}
              </span>
            </MenuItem>
          ))}
        </>
      )}
    </SceneMenu>
  );
}
