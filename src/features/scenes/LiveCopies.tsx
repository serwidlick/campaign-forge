import { useVerifiedCopies } from "@/features/table/use-verified-copies";
import { screenNames } from "@/features/table/now-playing-screens";
import { SaveLiveScene } from "@/features/table/SaveLiveScene";
import {
  lastLiveCopies,
  type createScreenController,
} from "@/features/table/screen-controller";
import type { ScreenStatus } from "@/lib/types";
import {
  confirmedLiveCopy,
  screenAudience,
} from "@/features/table/screen-status";

export function LiveCopies({
  status,
  controller,
  disabled,
  onSaved,
}: {
  status: ScreenStatus;
  controller: ReturnType<typeof createScreenController>;
  disabled: boolean;
  onSaved?: () => void;
}) {
  const { targets } = screenAudience(status);
  const saved = useVerifiedCopies(controller);
  return (
    <>
      {lastLiveCopies(status).map((s) => {
        const group = targets.filter((t) => t.variant === s.variant);
        const sources = group.filter(confirmedLiveCopy);
        return (
          <div key={s.target} className="text-amber-200">
            <p>
              Replacing{" "}
              {screenNames(
                (sources.length ? sources : group).map((t) => t.target),
              )}{" "}
              will remove the last live copy of “{s.title}”.
            </p>
            {s.variant && saved.includes(s.variant) && (
              <span role="status" className="text-green-300">
                A copy of “{s.title}” was saved to Scenes this session.
              </span>
            )}
            <SaveLiveScene
              controller={controller}
              screens={group}
              verified={saved}
              disabled={disabled}
              onSaved={onSaved}
            />
          </div>
        );
      })}
    </>
  );
}
