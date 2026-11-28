import { expectedEpisodeFilename } from "./filenameEpisodeMatcher.js";
import { scraperIdFromPluginBingeGroup } from "./pluginBingeGroup.js";
import { isAutoPlayEffectivelyEnabled, selectAutoPlayStream } from "./streamAutoPlaySelector.js";

// Android TV reuses the binge group a series was last played from only while both
// "Prefer Binge Group" and "Reuse Binge Group" are on (StreamScreenViewModel).
// `saved` is the series' latest StreamPreferencesStore entry.
export function rememberedBingeGroup(settings = {}, saved = null) {
  return settings.streamAutoPlayPreferBingeGroupForNextEpisode &&
    settings.streamAutoPlayReuseBingeGroup
    ? String(saved?.bingeGroup || "").trim()
    : "";
}

// How long the stream screen waits for the remembered source when it has not
// answered yet. Plugin sources often take longer than the auto-play timeout.
export const REMEMBERED_SOURCE_WAIT_MS = 20000;

// Whether the source the remembered group came from has finished answering,
// from the search's reports of finished sources (`settledSources`: { addonName },
// { scraperId } or { allPlugins }), also when it answered with nothing. A plugin
// group names its scraper, which "group streams by repository" hides behind a
// name shared by the whole repository, so a plugin is matched by scraper id. A
// named source without a chip once sources report is no longer installed.
// null when the entry does not say where it came from (saved before the source
// name was kept, and not a plugin group).
export function rememberedSourceAnswered(saved = null, settledSources = [], chips = []) {
  const scraperId = scraperIdFromPluginBingeGroup(saved?.bingeGroup);
  const name = String(saved?.addonName || "").trim();
  if (!scraperId && !name) return null;
  if (!settledSources.length) return false;
  if (name && !(chips || []).some((chip) => chip?.name === name)) return true;
  return settledSources.some((source) =>
    scraperId ? source?.allPlugins || source?.scraperId === scraperId : source?.addonName === name
  );
}

// The stream screen's auto-play pick, as Android's applySuccess: a stream of the
// remembered group plays as soon as it is listed, even in Manual mode, preferring
// the same file name (moved to this episode), then the same info hash. The normal
// auto-play rules wait until the search settles: every source answered or the
// auto-play timeout elapsed. Unlike Android, while the remembered source is
// still answering (`groupSettled` false) the normal rules wait for it too, so a
// slow plugin is not passed over by a faster source or a short timeout.
// `listShown` is true once the list is on screen.
export function chooseStreamToAutoPlay(streams, options = {}) {
  const settings = options.settings || {};
  const saved = options.saved || null;
  const group = rememberedBingeGroup(settings, saved);
  const mode = String(settings.streamAutoPlayMode || "MANUAL").toUpperCase();
  if ((mode === "MANUAL" && !group) || !isAutoPlayEffectivelyEnabled(settings)) {
    return null;
  }
  const selection = {
    mode: settings.streamAutoPlayMode,
    source: settings.streamAutoPlaySource,
    regexPattern: settings.streamAutoPlayRegex,
    installedAddonNames: options.installedAddonNames,
    selectedAddons: settings.streamAutoPlaySelectedAddons,
    selectedPlugins: settings.streamAutoPlaySelectedPlugins,
    preferredBingeGroup: group,
    preferredFilename: group
      ? expectedEpisodeFilename(saved?.filename, options.season, options.episode ?? 0)
      : null,
    preferredInfoHash: group ? saved?.infoHash : null,
    preferBingeGroupInSelection: Boolean(group)
  };
  // Once the list is on screen a late stream of the group must not start by
  // itself while the user browses (Android keeps the list hidden until it has
  // picked). Only the normal rules may still pick when the search settles.
  if (options.listShown) {
    return mode !== "MANUAL" && options.settled ? selectAutoPlayStream(streams, selection) : null;
  }
  const groupMatch = group
    ? selectAutoPlayStream(streams, { ...selection, bingeGroupOnly: true })
    : null;
  if (groupMatch) {
    return groupMatch;
  }
  if (group && !options.groupSettled) {
    return null;
  }
  return options.settled ? selectAutoPlayStream(streams, selection) : null;
}
