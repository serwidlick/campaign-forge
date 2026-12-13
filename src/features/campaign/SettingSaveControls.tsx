import { X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";

import type { useSettingWriter } from "./use-setting-writer";

export function SettingRecovery({
  retry,
  discard,
}: {
  retry: () => unknown;
  discard: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  return (
    <>
      <Button
        size="sm"
        disabled={retrying}
        onClick={async () => {
          setRetrying(true);
          try {
            await retry();
          } finally {
            setRetrying(false);
          }
        }}
      >
        Retry save
      </Button>
      <Button size="sm" variant="ghost" disabled={retrying} onClick={discard}>
        Discard changes
      </Button>
    </>
  );
}

export function SettingSaveControls({
  writer,
  onClose,
}: {
  writer: ReturnType<typeof useSettingWriter>;
  onClose: () => void;
}) {
  if (writer.failed) {
    return (
      <SettingRecovery
        retry={writer.retry}
        discard={() => {
          writer.cancel();
          onClose();
        }}
      />
    );
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={async () => {
        if (await writer.flush()) onClose();
      }}
      aria-label="Close"
    >
      <X size={14} />
    </Button>
  );
}
