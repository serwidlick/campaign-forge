import { useState } from "react";

import { WhatsNewPanel } from "./WhatsNewPanel";

/** Opens the changelog. Each welcome screen gives it its own look. */
export function WhatsNewButton({
  className,
  onFocus,
}: {
  className: string;
  onFocus?: () => void;
}) {
  const [reading, setReading] = useState(false);
  return (
    <>
      <button
        type="button"
        onFocus={onFocus}
        onClick={() => setReading(true)}
        className={className}
      >
        What’s new
      </button>
      {reading && <WhatsNewPanel close={() => setReading(false)} />}
    </>
  );
}
