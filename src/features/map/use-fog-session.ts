import { useEffect, useRef, useState } from "react";
import type { Element } from "@/lib/types";
import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import {
  flushCampaignSaves,
  holdMapDraft,
  shownElement,
  useCampaignStore,
} from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";
import { historyOf, type FogHistory } from "./fog-drawing";
import type { FogEdit, FogPreview, FogWrite } from "./fog-model";

export function useFogSession(
  element: Element,
  done: (updated?: number) => void,
) {
  const { id } = element;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const disconnected = useTableStore(
    (s) => !!s.session && s.connection !== "connected",
  );
  const [edit, setEdit] = useState<FogEdit | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [preview, setPreview] = useState<FogPreview | null>(null);
  // A delayed preview cannot outlive the file, lease or connection it used.
  const previewRequest = useRef(0);
  const [history, setHistory] = useState<FogHistory>(() => historyOf([]));
  const [attempt, setAttempt] = useState<{
    previous?: Pick<
      FogEdit,
      "baseVersion" | "imageDigest" | "needsReset" | "revealed"
    >;
  }>({});
  const releasing = useRef<Promise<unknown> | undefined>(undefined);

  useEffect(() => holdMapDraft(id), [id]);

  // The effect owns the lease from the instant Begin returns, including a
  // late reply after unmount. Rechecking replaces only the lease, never the
  // user's unsaved brush history.
  useEffect(() => {
    let cancelled = false;
    let interrupted = false;
    let token: string | undefined;
    const { previous } = attempt;
    const request = { action: "fog", campaignId, id };
    const discard = () => {
      if (!token) return;
      releasing.current = sceneCommand({
        ...request,
        operation: "discard",
        token,
        baseVersion: "",
      }).catch(() => {
        // The host also expires leases that cannot be released offline.
      });
      token = undefined;
    };
    const stop = useTableStore.subscribe((next, last) => {
      if (
        next.connection === last.connection ||
        next.connection === "connected"
      )
        return;
      interrupted = true;
      previewRequest.current++;
      setPreview(null);
      setInvalid(true);
      setError("Connection lost. Recheck the saved map before resuming.");
    });

    async function open() {
      await releasing.current;
      if (cancelled || interrupted) return;
      if (!(await flushCampaignSaves()))
        throw new Error("Finish saving the page before editing fog.");
      if (cancelled || interrupted) return;
      const state = useCampaignStore.getState();
      const baseVersion = shownElement(state, id)?.version;
      if (
        !campaignId ||
        campaignId !== state.campaign?.id ||
        !baseVersion ||
        (previous && previous.baseVersion !== baseVersion)
      )
        throw new Error("The map changed. Open the latest map first.");
      const result = await sceneCommand<FogEdit>({
        ...request,
        operation: "begin",
        baseVersion,
      });
      token = result.token;
      if (cancelled) return discard();
      if (interrupted) return;
      if (
        previous &&
        (result.imageDigest !== previous.imageDigest ||
          result.needsReset !== previous.needsReset)
      ) {
        discard();
        throw new Error(
          "The image changed. Discard and reopen this map to review it.",
        );
      }
      setEdit({
        ...result,
        baseVersion,
        revealed: previous?.revealed ?? result.revealed,
      });
      if (!previous) setHistory(historyOf(result.revealed));
      setInvalid(false);
    }
    void open()
      .catch((err) => {
        if (!cancelled && !interrupted) setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
      stop();
      discard();
    };
  }, [id, campaignId, attempt]);

  useEffect(() => {
    if (!edit || invalid || disconnected) return;
    let cancelled = false;
    const invalidatePreview = () => {
      previewRequest.current += 1;
    };
    const stale = (message: string) => {
      if (cancelled) return;
      invalidatePreview();
      setInvalid(true);
      setPreview(null);
      setError(message);
    };
    const check = async () => {
      try {
        await sceneCommand({
          action: "fog",
          operation: "keep",
          id,
          campaignId,
          baseVersion: edit.baseVersion,
          token: edit.token,
          imageDigest: edit.imageDigest,
        });
      } catch (err) {
        stale(errorMessage(err));
      }
    };
    let verify: ReturnType<typeof setTimeout> | undefined;
    const unlisten = storage.onFilesChanged((changes) => {
      if (
        cancelled ||
        !(
          changes.listChanged ||
          changes.campaignChanged ||
          changes.elementIds.length
        )
      )
        return;
      // Linked pages can change visibility independently of the map.
      invalidatePreview();
      setPreview(null);
      if (
        changes.listChanged ||
        changes.campaignChanged ||
        changes.elementIds.includes(id)
      ) {
        clearTimeout(verify);
        verify = setTimeout(() => void check(), 100);
      }
    });
    const interval = setInterval(() => void check(), 15000);
    return () => {
      cancelled = true;
      invalidatePreview();
      clearInterval(interval);
      clearTimeout(verify);
      void unlisten.then((stop) => stop());
    };
  }, [id, campaignId, edit, invalid, disconnected]);

  async function previewDraft() {
    if (!edit || busy || invalid || disconnected) return;
    const ticket = ++previewRequest.current;
    if (preview) {
      setPreview(null);
      return;
    }
    setError("");
    setBusy(true);
    try {
      const { baseVersion, imageDigest, token } = edit;
      const result = await sceneCommand<FogPreview>({
        action: "fog",
        operation: "preview",
        id,
        campaignId,
        baseVersion,
        imageDigest,
        token,
        revealed: history.current,
      });
      if (ticket === previewRequest.current) setPreview(result);
    } catch (err) {
      if (ticket === previewRequest.current) setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function save(operation: "apply" | "reset" | "private" | "disable") {
    if (!edit || busy || disconnected || (invalid && operation !== "private"))
      return;
    setError("");
    setBusy(true);
    try {
      const { token, baseVersion, imageDigest } = edit;
      const request: FogWrite =
        operation === "private"
          ? { operation, baseVersion }
          : operation === "apply"
            ? {
                operation,
                baseVersion,
                token,
                imageDigest,
                revealed: history.current,
              }
            : { operation, baseVersion, token, imageDigest };
      const result = await useCampaignStore.getState().saveFog(id, request);
      if (operation === "private") {
        setEdit({ ...edit, baseVersion: result.element.version! });
        setPreview(null);
      } else done(result.updated);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function reopen() {
    if (busy || disconnected) return;
    setBusy(true);
    setError("");
    setPreview(null);
    if (!edit) return setAttempt({});
    const { baseVersion, imageDigest, needsReset, revealed } = edit;
    setAttempt({
      previous: { baseVersion, imageDigest, needsReset, revealed },
    });
  }

  return {
    edit,
    busy,
    error,
    setError,
    invalid,
    disconnected,
    history,
    setHistory,
    preview: invalid || disconnected ? null : preview,
    previewDraft,
    save,
    reopen,
  };
}
