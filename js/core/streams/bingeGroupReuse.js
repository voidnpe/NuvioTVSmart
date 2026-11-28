import { expectedEpisodeFilename } from "./filenameEpisodeMatcher.js";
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

// The stream screen's auto-play pick, as Android's applySuccess: a stream of the
// remembered group plays as soon as it is listed, even in Manual mode, preferring
// the same file name (moved to this episode), then the same info hash. The normal
// auto-play rules wait until the search settles: every source answered or the
// auto-play timeout elapsed. `listShown` is true once the list is on screen.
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
  return options.settled ? selectAutoPlayStream(streams, selection) : null;
}
