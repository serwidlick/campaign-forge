import React, { useEffect, useState } from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ClockPanel } from "@/features/factions/ClockPanel";
import { ArrivalForm } from "@/features/map/ArrivalForm";
import { TimelineList } from "@/features/timeline/TimelineList";
import { WorldReview } from "@/features/timeline/WorldReview";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

// The real screens and store over a campaign kept in memory.
const copy = (v) => JSON.parse(JSON.stringify(v));
const date = (month, day) => ({ year: 1492, month, day });
const page = (type, id, name, extra = {}) => ({
  ...{ id, type, name, tags: [], links: [], version: "1", body: "" },
  ...extra,
});
const clock = (id, name, extra) => ({
  owner: { type: "faction", id: "smugglers" },
  size: 6,
  value: 3,
  ...{ id, name },
  ...extra,
});
const world = (window.world = {
  campaign: {
    id: "c",
    path: "C:/c",
    name: "The Salt Road",
    calendar: {
      name: "Harbour reckoning",
      weekdays: [],
      months: [
        { name: "Thaw", days: 20 },
        { name: "High Sun", days: 45 },
      ],
      eras: [],
      today: date(1, 10),
    },
    clocks: [
      clock("watch", "Buy the harbour watch", {
        every: 7,
        through: date(1, 10),
        outcome: "The harbour watch answers to the Smugglers",
      }),
      clock("tunnel", "Dig the tunnel", { every: 1, through: date(1, 10) }),
      clock("rumour", "Spread the rumour", { value: 1, size: 4 }),
    ],
  },
  elements: [
    page("faction", "smugglers", "Salt Smugglers"),
    page("event", "fair", "The Frost Fair", { when: date(1, 17) }),
    page("event", "tax", "Tax day", { when: date(1, 18), until: date(1, 20) }),
  ],
});
Object.assign(storage, {
  getCampaign: async () => copy(world.campaign),
  listElements: async () => copy(world.elements),
  listTrash: async () => [],
  readElement: async (id) => copy(world.elements.find((e) => e.id === id)),
  updateCampaign: async ({ extra }) => {
    Object.assign(world.campaign, copy(extra));
    return copy(world.campaign);
  },
  createElement: async (type, name, extra) => {
    world.elements.push(page(type, crypto.randomUUID(), name, copy(extra)));
    return copy(world.elements.at(-1));
  },
  saveElement: async ({ id, name, body, extra }) => {
    const saved = world.elements.find((e) => e.id === id);
    Object.assign(saved, { name, body }, copy(extra));
    return copy(saved);
  },
  resolveClock: async (input) => {
    const saved = world.campaign.clocks.find((c) => c.id === input.clock);
    saved.value = input.value;
    if (input.through) saved.through = input.through;
    if (input.completed) saved.completed = input.completed;
    if (input.event) {
      const { event, name, when, body } = input.event;
      world.campaign.worldReview ??= {};
      (world.campaign.worldReview.seen ??= []).push({ event });
      world.elements.push(page("event", event, name, { when, body }));
    }
    return {
      campaign: copy(world.campaign),
      event: input.event ? { id: input.event.event } : null,
      repeated: false,
      pending: null,
    };
  },
});
window.elsewhere = (id, change) => {
  Object.assign(
    world.campaign.clocks.find((c) => c.id === id),
    change,
  );
  useCampaignStore.setState({ campaign: copy(world.campaign) });
};
useCampaignStore.setState({
  campaign: copy(world.campaign),
  elements: copy(world.elements),
  trash: [],
});

function Screen() {
  const [review, setReview] = useState(false);
  const [tool, setTool] = useState("timeline");
  useEffect(() => {
    window.show = setTool;
  }, []);
  if (tool === "clocks")
    return (
      <div className="p-6">
        <ClockPanel element={world.elements[0]} />
      </div>
    );
  if (tool === "map")
    return (
      <div className="p-6">
        <ArrivalForm
          map={{ id: "coast", name: "The Coast" }}
          route="North road"
          distance={50}
          paces={[{ id: "foot", label: "On foot", perDay: 24 }]}
        />
      </div>
    );
  return (
    <div className="flex h-full">
      <div className="flex w-[300px] flex-col bg-ink-850">
        <TimelineList
          selectedId={null}
          calendarOpen={false}
          onOpenCalendar={() => {}}
          reviewing={review}
          onReview={setReview}
        />
      </div>
      <div className="min-w-0 flex-1">
        {review && <WorldReview onClose={() => setReview(false)} />}
      </div>
    </div>
  );
}
createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 flex-col bg-ink-950 text-ink-100">
    <div className="min-h-0 flex-1">
      <Screen />
    </div>
  </div>,
);
