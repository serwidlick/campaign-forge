import { DocumentPanel } from "@/features/documents/DocumentPanel";
import { EncounterPanel } from "@/features/encounters/EncounterPanel";
import { deferredPanel } from "@/components/deferred-panel";
import { ArcPanel } from "@/features/sessions/ArcPanel";
import { SessionPanel } from "@/features/sessions/SessionPanel";
import { JournalPanel } from "@/features/journal/JournalPanel";
import { ClockPanel } from "@/features/factions/ClockPanel";
import { EventPanel } from "@/features/timeline/EventPanel";
import { CharacterSheet5e } from "@/features/templates/CharacterSheet5e";
import { QuestPanel } from "@/features/quests/QuestPanel";
import { rulesOf } from "@/features/templates/rulesets";
import { StatBlock5e } from "@/features/templates/StatBlock5e";
import { RandomTablePanel } from "@/features/tables/RandomTablePanel";
import type { Element } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { CharacterRoleField } from "./CharacterRoleField";
import { ElementEditor } from "./ElementEditor";
import { NotePanel } from "./NotePanel";

const MapPanel = deferredPanel(() =>
  import("@/features/map/MapPanel").then((m) => m.MapPanel),
);

/**
 * Picks the kind-specific panel for an element. Every kind shares the same
 * header, Markdown body and backlinks; sessions and arcs add structure above.
 */
export function ElementEditorFor({ element }: { element: Element }) {
  const campaign = useCampaignStore((s) => s.campaign);
  const rules = rulesOf(campaign);
  switch (element.type) {
    case "creature":
      return (
        <ElementEditor
          element={element}
          panel={
            rules === "dnd5e" ? <StatBlock5e element={element} /> : undefined
          }
        />
      );
    case "character":
      return (
        <ElementEditor
          element={element}
          panel={
            <div className="space-y-4">
              <CharacterRoleField element={element} />
              {rules === "dnd5e" && <CharacterSheet5e element={element} />}
            </div>
          }
        />
      );
    case "session":
      return (
        <ElementEditor
          element={element}
          panel={<SessionPanel element={element} />}
        />
      );
    case "arc":
      return (
        <ElementEditor
          element={element}
          panel={<ArcPanel element={element} />}
        />
      );
    case "encounter":
      return (
        <ElementEditor
          element={element}
          panel={<EncounterPanel element={element} />}
        />
      );
    case "journal":
      return (
        <ElementEditor
          element={element}
          panel={<JournalPanel element={element} />}
        />
      );
    case "event":
      return (
        <ElementEditor
          element={element}
          panel={<EventPanel element={element} />}
        />
      );
    case "faction":
      return (
        <ElementEditor
          element={element}
          panel={<ClockPanel element={element} />}
        />
      );
    case "document":
      return (
        <ElementEditor
          element={element}
          panel={<DocumentPanel element={element} />}
        />
      );
    case "map":
      return (
        <ElementEditor
          element={element}
          panel={<MapPanel element={element} />}
        />
      );
    case "quest":
      return (
        <ElementEditor
          element={element}
          panel={<QuestPanel element={element} />}
        />
      );
    case "note":
      return (
        <ElementEditor
          element={element}
          panel={<NotePanel element={element} />}
        />
      );
    case "random-table":
      return (
        <ElementEditor
          element={element}
          panel={(body) => <RandomTablePanel element={element} body={body} />}
        />
      );
    default:
      return <ElementEditor element={element} />;
  }
}
