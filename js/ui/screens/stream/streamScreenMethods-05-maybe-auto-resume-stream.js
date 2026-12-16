import { chooseStreamToAutoPlay, rememberedBingeGroup, rememberedSourceAnswered } from "../../../core/streams/bingeGroupReuse.js";
import { StreamLinkCacheStore, activeStreamLinkProfile } from "../../../data/local/streamLinkCacheStore.js";
import { cachedStreamLinkCandidate } from "../../../core/streams/streamLinkReuse.js";
/* eslint-disable no-unused-vars */
import * as internals from "./streamScreen.js";

export function createStreamScreenMethods05() {
  const {
    Router,
    DirectDebridResolver,
    UsenetResolver,
    WebOsEngineFsResolver,
    TizenStreamingServerResolver,
    addonRepository,
    PlayerSettingsStore,
    StreamPreferencesStore,
    buildStreamResumeIdentity,
    t,
    clamp,
    escapeHtml,
    streamMergeKey,
    getStreamHeadline,
    getOrderedFilterNames,
    sortStreamsByAddonOrder
  } = internals;

  return {
    tryResumeCachedStreamLink() {
      const settings = PlayerSettingsStore.get();
      if (
        this.autoResumeAttempted ||
        this.params?.manualSelection ||
        !settings.streamReuseLastLinkEnabled ||
        this.streamLinkCacheProfileId !== activeStreamLinkProfile()
      )
        return false;
      const cached = StreamLinkCacheStore.getValid(
        this.params || {},
        Number(settings.streamReuseLastLinkCacheHours || 24) * 3600000,
        this.streamLinkCacheProfileId
      );
      if (!cached) return false;
      const candidate = cachedStreamLinkCandidate(cached);
      if (
        cached.infoHash &&
        !DirectDebridResolver.canResolveStream(candidate) &&
        !UsenetResolver?.canResolveStream?.(candidate) &&
        !WebOsEngineFsResolver.canResolveStream(candidate) &&
        !TizenStreamingServerResolver.canResolveStream(candidate)
      )
        return false;
      this.autoResumeAttempted = true;
      this.autoPlayAttempted = true;
      this.autoResumeUiActive = true;
      this.streams = [candidate];
      this.addonFilter = "all";
      void this.playStream(candidate.id, { cachedLink: cached, autoSelected: true });
      return true;
    },
    maybeAutoResumeStream({ allLoaded = false } = {}) {
      if (this.autoResumeAttempted || this.params?.manualSelection) {
        return;
      }
      const settings = PlayerSettingsStore.get();
      const reusableStream = settings.streamReuseLastLinkEnabled
        ? StreamPreferencesStore.getValid(
            this.params?.itemId,
            this.params?.videoId || this.params?.itemId,
            Number(settings.streamReuseLastLinkCacheHours || 24) * 60 * 60 * 1000
          )
        : null;
      const progressIdentity = reusableStream ? String(this.params?.resumeStreamIdentity || "").trim() : "";
      const preferredStreamId = String(reusableStream?.streamId || "").trim();
      const canReuseStoredStream = Boolean(this.params?.continueWatchingBackHome && !this.params?.manualSelection && reusableStream);
      const cachedIdentity = canReuseStoredStream ? String(reusableStream?.resumeIdentity || "").trim() : "";
      const canReusePreferredStream = Boolean(canReuseStoredStream && preferredStreamId);
      if (!progressIdentity && !cachedIdentity && !canReusePreferredStream) {
        this.autoResumeUiActive = false;
        return;
      }
      if (!this.streams.length) {
        if (!this.loading) {
          this.autoResumeAttempted = true;
          this.autoResumeUiActive = false;
          this.requestRender({ delayMs: 0 });
        }
        return;
      }
      const identityMatch =
        this.streams.find((stream) => {
          const stableIdentity = buildStreamResumeIdentity(stream);
          return Boolean(
            (cachedIdentity && stableIdentity === cachedIdentity) ||
            (progressIdentity && (stableIdentity === progressIdentity || streamMergeKey(stream) === progressIdentity))
          );
        }) || null;
      // Stream preferences are stored per profile and per video. They are the
      // Web equivalent of Android's local stream-link cache and remain available
      // even when the selected progress source cannot carry stream metadata.
      const match =
        identityMatch || (canReusePreferredStream ? this.streams.find((stream) => String(stream?.id || "") === preferredStreamId) : null);
      if (match?.id) {
        this.autoResumeAttempted = true;
        void this.playStream(match.id, { autoSelected: true });
        return;
      }
      if (!allLoaded && !this.streamSearchCompleted) {
        return;
      }
      // The remembered source is no longer available. Fall back to the normal
      // source panel instead of leaving the direct-resume loading state visible.
      this.autoResumeAttempted = true;
      this.autoResumeUiActive = false;
      this.requestRender({ delayMs: 0 });
    },
    maybeAutoPlayStream({ allLoaded = false } = {}) {
      if (this.autoResumeUiActive || this.autoPlayAttempted || this.autoPlayCountdown) {
        return;
      }
      // Resume already navigated away, or the user asked to pick the source.
      if (Router.getCurrent() !== "stream" || this.params?.manualSelection) {
        return;
      }
      const installedAddonNames = new Set(
        (addonRepository.getCachedInstalledAddons() || [])
          .map((addon) => String(addon?.displayName || addon?.name || "").trim())
          .filter(Boolean)
      );
      const settings = PlayerSettingsStore.get();
      const saved = StreamPreferencesStore.getLatestForContent(this.params?.itemId);
      const settled = allLoaded || this.autoPlaySelectionReady;
      const group = rememberedBingeGroup(settings, saved);
      // The remembered source has answered, every source has, or the wait for
      // it is over: from here the normal rules may pick and the list may show.
      // An entry that does not say where it came from waits as on Android, for
      // the search to settle.
      const answered = rememberedSourceAnswered(saved, this.settledSources, this.sourceChips);
      const groupSettled = !group || allLoaded || this.rememberedSourceWaitOver || (answered ?? settled);
      const selected = chooseStreamToAutoPlay(
        this.getFilteredStreams().filter((stream) => !stream.partyShared),
        {
          settings,
          saved,
          season: this.params?.season,
          episode: this.params?.episode,
          installedAddonNames,
          settled,
          groupSettled,
          listShown: !this.bingeGroupReuseUiActive
        }
      );
      if (selected?.id) {
        this.autoPlayAttempted = true;
        this.cancelAutoPlaySelectionWait();
        void this.playStream(selected.id, { autoSelected: true });
        return;
      }
      if (allLoaded) {
        this.autoPlayAttempted = true;
      }
      // The remembered source had nothing for this episode and the normal rules
      // picked nothing yet: show the list, saying why it did not continue from
      // there (by name when the entry kept it). The normal rules may still pick
      // once the search settles; with an unlimited auto-play timeout that is
      // only when every source answered, too long to keep the overlay. A list
      // already on screen (a watch party's shared link) gets no line.
      if (group && groupSettled && this.bingeGroupReuseUiActive) {
        this.bingeGroupMissingShown = true;
        this.cancelRememberedSourceWait();
        this.bingeGroupReuseUiActive = false;
        this.bingeGroupMissingSource = String(saved?.addonName || "").trim();
        this.requestRender({ delayMs: 0 });
      }
    },
    cancelRememberedSourceWait() {
      if (this.rememberedSourceWaitTimer) {
        clearTimeout(this.rememberedSourceWaitTimer);
        this.rememberedSourceWaitTimer = null;
      }
    },
    cancelAutoPlaySelectionWait() {
      this.cancelRememberedSourceWait();
      if (this.autoPlaySelectionWaitTimer) {
        clearTimeout(this.autoPlaySelectionWaitTimer);
        this.autoPlaySelectionWaitTimer = null;
      }
    },
    startAutoPlayCountdown(stream, seconds) {
      this.cancelAutoPlayCountdown();
      // Focus the chosen stream so cancelling leaves the user on it.
      const visible = this.getFilteredStreams();
      const idx = visible.findIndex((entry) => String(entry?.id || "") === String(stream.id || ""));
      if (idx >= 0) {
        this.focusState = { zone: "card", index: idx, row: idx, action: "play" };
      }
      const total = Math.max(0, Math.trunc(Number(seconds) || 0));
      if (total <= 0) {
        void this.playStream(stream.id, { autoSelected: true });
        return;
      }
      this.autoPlayCountdown = {
        streamId: stream.id,
        label: getStreamHeadline(stream) || stream.addonName || "stream",
        secondsLeft: total
      };
      this.requestRender({ delayMs: 0 });
      this.autoPlayTimer = setInterval(() => {
        if (!this.autoPlayCountdown) {
          return;
        }
        this.autoPlayCountdown.secondsLeft -= 1;
        if (this.autoPlayCountdown.secondsLeft <= 0) {
          const targetId = this.autoPlayCountdown.streamId;
          this.cancelAutoPlayCountdown();
          void this.playStream(targetId, { autoSelected: true });
          return;
        }
        this.requestRender({ delayMs: 0 });
      }, 1000);
    },
    cancelAutoPlayCountdown() {
      if (this.autoPlayTimer) {
        clearInterval(this.autoPlayTimer);
        this.autoPlayTimer = null;
      }
      if (this.autoPlayCountdown) {
        this.autoPlayCountdown = null;
        this.requestRender({ delayMs: 0 });
      }
    },
    renderAutoPlayOverlay() {
      if (!this.autoPlayCountdown) {
        return "";
      }
      const { label, secondsLeft } = this.autoPlayCountdown;
      return `
          <div class="stream-route-autoplay">
            <div class="stream-route-autoplay-card">
              <div class="stream-route-autoplay-title">${escapeHtml(t("stream_autoplay_title", {}, "Auto-playing"))}</div>
              <div class="stream-route-autoplay-name">${escapeHtml(label)}</div>
              <div class="stream-route-autoplay-count">${escapeHtml(t("stream_autoplay_countdown", [secondsLeft], `Starting in ${secondsLeft}s`))}</div>
              <div class="stream-route-autoplay-hint">${escapeHtml(t("stream_autoplay_hint", {}, "Press OK to play now, or any key to choose manually"))}</div>
            </div>
          </div>`;
    },
    renderContinueWatchingResumeOverlay() {
      if (!this.autoResumeUiActive && !this.bingeGroupReuseUiActive) {
        return "";
      }
      const title = String(this.params?.episodeTitle || this.params?.itemTitle || this.params?.playerTitle || "").trim();
      return `
          <div class="stream-route-autoplay">
            <div class="stream-route-autoplay-card">
              <div class="stream-route-autoplay-title">${escapeHtml(t("stream_finding_source", {}, "Finding stream source"))}</div>
              ${title ? `<div class="stream-route-autoplay-name">${escapeHtml(title)}</div>` : ""}
            </div>
          </div>`;
    },
    scheduleErrorChipCleanup() {
      if (this.errorChipTimer) {
        clearTimeout(this.errorChipTimer);
        this.errorChipTimer = null;
      }
      if (!this.sourceChips.some((chip) => chip.status === "error")) {
        return;
      }
      this.errorChipTimer = setTimeout(() => {
        this.errorChipTimer = null;
        this.sourceChips = this.sourceChips.filter((chip) => chip.status !== "error");
        if (!this.refreshSourceChipsOnly()) {
          this.requestRender();
        }
      }, 1600);
    },
    getOrderedFilterNames() {
      const cache = this.getStreamOrderCache();
      if (!cache.filterNames) {
        cache.filterNames = getOrderedFilterNames(this.sourceChips, this.streams);
      }
      return cache.filterNames;
    },
    // The add-on order of the streams, the chip order and each filter's list
    // depend only on the streams, the chips' names and order indexes, and a
    // party's shared link. A chip move renders again with the same inputs;
    // sorting the whole list (thousands of torrent results) for the chip row
    // and for the list on every move was most of its script time. The cache
    // is checked against those inputs rather than dropped on every render.
    // Chips are updated in place while sources answer, so they are compared
    // by name and order index; a status change does not affect the order.
    getStreamOrderCache() {
      const shared = this.getPartySharedEntry();
      const chips = Array.isArray(this.sourceChips) ? this.sourceChips : [];
      const chipKey = chips.map((chip) => `${chip?.name}\u0000${chip?.orderIndex ?? ""}`).join("\u0001");
      const streamCount = Array.isArray(this.streams) ? this.streams.length : 0;
      const cache = this._filteredStreamsCache;
      if (
        cache &&
        cache.streams === this.streams &&
        cache.streamCount === streamCount &&
        cache.chipKey === chipKey &&
        cache.shared === shared
      ) {
        return cache;
      }
      this._filteredStreamsCache = {
        streams: this.streams,
        streamCount,
        chipKey,
        shared,
        ordered: null,
        filterNames: null,
        results: new Map()
      };
      return this._filteredStreamsCache;
    },
    getFilteredStreams(filter = this.addonFilter) {
      // The source order is shared by every filter: a render asks for the
      // selected filter and for "all", and a chip move for the next one.
      const cache = this.getStreamOrderCache();
      if (!cache.ordered) {
        cache.ordered = sortStreamsByAddonOrder(this.streams, this.sourceChips);
      }
      let result = cache.results.get(filter);
      if (!result) {
        // The party host's shared link is listed first in every filter (Android).
        const filtered = filter === "all" ? cache.ordered : cache.ordered.filter((stream) => stream.addonName === filter);
        result = cache.shared ? [cache.shared, ...filtered] : filtered;
        cache.results.set(filter, result);
      }
      return result;
    },
    hasPendingSourceLoads(filter = this.addonFilter) {
      if (this.loading) {
        return true;
      }
      if (!Array.isArray(this.sourceChips) || !this.sourceChips.length) {
        return false;
      }
      if (filter === "all") {
        return this.sourceChips.some((chip) => chip.status === "loading");
      }
      return this.sourceChips.some((chip) => chip.name === filter && chip.status === "loading");
    },
    setAddonFilter(nextFilter, preferredZone = "filter", preferredIndex = 0) {
      this.streamUserMovedFocus = true;
      const targetFilter = String(nextFilter || "all");
      const filterChanged = targetFilter !== this.addonFilter;
      this.addonFilter = targetFilter;
      const filtered = this.getFilteredStreams(targetFilter);
      if (preferredZone === "card" && filtered.length) {
        this.focusState = {
          zone: "card",
          // Carrying the previous row index into a different source's list picks
          // an unrelated stream. Each tab is its own list, so start at the top.
          row: filterChanged ? 0 : clamp(preferredIndex, 0, filtered.length - 1),
          action: "play"
        };
      } else {
        const ordered = ["all", ...this.getOrderedFilterNames()];
        this.focusState = {
          zone: "filter",
          index: 1 + clamp(ordered.indexOf(targetFilter), 0, Math.max(0, ordered.length - 1))
        };
      }
      // Android's LazyColumn effect is keyed by the selected addon, so
      // reselecting the active chip does not jump the list back to the top.
      if (filterChanged) {
        this.listScrollTop = 0;
        this.streamVirtualFocusReset = true;
      }
      if (preferredZone === "card" && filtered.length) {
        this.streamVirtualPreferredIndex = filterChanged ? 0 : clamp(preferredIndex, 0, filtered.length - 1);
      }
      if (this.applyAddonFilterInPlace({ filterChanged })) {
        return;
      }
      this.render();
    }
  };
}
