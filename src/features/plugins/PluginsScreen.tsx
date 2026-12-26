import { Puzzle, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/Button";
import { errorMessage, plugins as pluginsApi } from "@/lib/tauri";
import type { PluginAudience, PluginSetting } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

import { AUDIENCES, audienceHint, onForGm, radioTarget } from "./plugin-model";
import { surfaceOf } from "./surfaces";

/**
 * The GM's plugin menu: every plugin built into the app, and who each one
 * is switched on for in this campaign. The choice is saved in
 * `campaign.json` at once; players at the table hear of it straight away.
 * A plugin the GM has for themselves opens right here.
 */
export function PluginsScreen({ onClose }: { onClose: () => void }) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  // Also changes when campaign.json is edited outside this screen.
  const campaignStamp = useCampaignStore((s) => s.campaign?.updatedAt);
  const reloadCampaignMeta = useCampaignStore((s) => s.reloadCampaignMeta);
  const [settings, setSettings] = useState<PluginSetting[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    pluginsApi.list().then(
      (list) => {
        if (stale) return;
        setSettings(list);
        // An earlier failure to load is over.
        setError(null);
      },
      (e: unknown) => {
        if (!stale) setError(errorMessage(e));
      },
    );
    return () => {
      stale = true;
    };
  }, [campaignId, campaignStamp]);

  async function choose(id: string, audience: PluginAudience) {
    if (!campaignId || saving !== null) return;
    setSaving(id);
    setError(null);
    try {
      setSettings(await pluginsApi.setAudience(campaignId, id, audience));
      // The store's copy of campaign.json is now behind the file.
      await reloadCampaignMeta();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-ink-800 px-6 py-4">
        <div className="flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">
            This campaign
          </div>
          <h2 className="mt-0.5 flex items-center gap-2 font-serif text-2xl font-semibold text-ink-100">
            <Puzzle size={20} className="text-ember-400" /> Plugins
          </h2>
          <p className="mt-1 text-xs text-ink-400">
            Extras you switch on for everyone, just yourself or just the
            players. Saved with the campaign, in campaign.json.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <X size={14} />
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-6">
        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200"
          >
            {error}
          </div>
        )}
        {settings === null && !error && (
          <p className="text-sm text-ink-500">Loading plugins…</p>
        )}
        {settings?.map((plugin) => {
          const surface = surfaceOf(plugin.id);
          const Icon = surface?.icon ?? Puzzle;
          const Surface = surface?.GmSurface ?? surface?.Surface;
          const usable =
            Surface !== undefined &&
            (surface?.GmSurface
              ? plugin.audience !== "off"
              : onForGm(plugin.audience));
          const open = usable && openId === plugin.id;
          // A plugin with its own place on screen says where, while it is
          // on for anyone.
          const where =
            plugin.audience !== "off" ? surface?.where : surface?.whenOff;
          return (
            <section
              key={plugin.id}
              aria-label={plugin.name}
              className="rounded-lg border border-ink-800 bg-ink-900/60 p-4"
            >
              <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                <Icon size={20} className="mt-0.5 shrink-0 text-ember-400" />
                <div className="min-w-48 flex-1">
                  <h3 className="text-sm font-semibold text-ink-100">
                    {plugin.name}
                  </h3>
                  <p className="mt-0.5 text-xs text-ink-400">
                    {plugin.description}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <div
                    role="radiogroup"
                    aria-label={`Who has ${plugin.name}`}
                    aria-busy={saving === plugin.id}
                    onKeyDown={(e) => {
                      // One tab stop; the arrows move and choose, as in any
                      // radio group.
                      const at = AUDIENCES.findIndex(
                        (a) => a.id === plugin.audience,
                      );
                      const to = radioTarget(e.key, at, AUDIENCES.length);
                      const next = to === null ? undefined : AUDIENCES[to];
                      if (!next) return;
                      e.preventDefault();
                      // Mid-save the choice stays put, and so does focus.
                      if (saving !== null) return;
                      e.currentTarget
                        .querySelectorAll<HTMLElement>('[role="radio"]')
                        [to ?? 0]?.focus();
                      if (next.id !== plugin.audience)
                        void choose(plugin.id, next.id);
                    }}
                    className="flex overflow-hidden rounded-md border border-ink-700"
                  >
                    {AUDIENCES.map((choice) => {
                      const checked = plugin.audience === choice.id;
                      return (
                        <button
                          key={choice.id}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          tabIndex={checked ? 0 : -1}
                          title={choice.hint}
                          // Not `disabled`: that would drop keyboard focus
                          // for the length of the save.
                          aria-disabled={saving === plugin.id}
                          onClick={() => {
                            if (!checked) void choose(plugin.id, choice.id);
                          }}
                          className={`border-r border-ink-700 px-2.5 py-1 text-xs font-medium transition-colors last:border-r-0 aria-disabled:cursor-wait ${
                            checked
                              ? choice.id === "off"
                                ? "bg-ink-700 text-ink-100"
                                : "bg-ember-500 text-ink-950"
                              : "bg-ink-900 text-ink-300 hover:bg-ink-800"
                          }`}
                        >
                          {choice.label}
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-[11px] text-ink-500">
                    {audienceHint(plugin.audience)}
                  </span>
                </div>
              </div>
              {where && (
                <p className="mt-3 border-t border-ink-800 pt-3 text-xs text-ink-400">
                  {where}
                </p>
              )}
              {usable && (
                <div className="mt-3 border-t border-ink-800 pt-3">
                  {open ? (
                    <>
                      <Surface />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="mt-3"
                        onClick={() => setOpenId(null)}
                      >
                        Put away
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setOpenId(plugin.id)}
                    >
                      Open {plugin.name}
                    </Button>
                  )}
                </div>
              )}
            </section>
          );
        })}
        {settings && (
          <p className="text-xs text-ink-600">
            Plugins are built into Campaign Forge. Players get the ones you
            switch on for them while they sit at your table.
          </p>
        )}
      </div>
    </div>
  );
}
