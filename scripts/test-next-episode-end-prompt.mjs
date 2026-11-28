import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const read = (name) =>
  readFile(new URL(`../js/ui/screens/player/${name}`, import.meta.url), "utf8");
const [promptSource, endSource] = await Promise.all([
  read("playerScreenMethods-20-sync-native-paused-state-for-pause-overlay.js"),
  read("playerScreenMethods-72-on-key-up.js")
]);

const NEXT = {
  videoId: "tt1:1:25",
  season: 1,
  episode: 25,
  episodeLabel: "S1E25",
  episodeTitle: "Next",
  hasAired: true
};

/** A player whose episode just ended naturally; `overrides` replace screen methods. */
function endedPlayer({ settings = {}, nextEpisode = NEXT, ...overrides } = {}) {
  const navigations = [];
  const internals = {
    PlayerController: {},
    PlayerSettingsStore: { get: () => ({ autoplayNextEpisode: false, ...settings }) },
    Router: {
      getCurrent: () => "player",
      popToExistingRoute: (route) => {
        navigations.push(route);
        return true;
      },
      navigate: (route) => navigations.push(route)
    },
    TrackingScrobbleService: { isEnabled: () => false },
    shouldEnterStillWatchingPrompt: () => false,
    t: (_key, _args, fallback) => fallback,
    escapeHtml: (value) => String(value),
    escapeAttribute: (value) => String(value)
  };
  const context = vm.createContext({ internals, canResolveMediaServerStream: () => false });
  const strip = (code) => code.replace(/^import .*$/gm, "").replace(/^export /gm, "");
  vm.runInContext(
    `${strip(promptSource)}\n${strip(endSource)}\nthis.methods = { ...createPlayerScreenMethods20(), ...createPlayerScreenMethods72() };`,
    context
  );
  const player = {
    ...context.methods,
    params: { itemId: "tt1", itemType: "series" },
    uiRefs: {},
    nextEpisodeLaunching: false,
    stillWatchingPromptVisible: false,
    nextEpisodeEndPromptVisible: false,
    played: [],
    isNaturalPlaybackCompletionEligible: () => true,
    hasPlaybackReachedNaturalEnd: () => true,
    resolveNextEpisodeInfo: () => nextEpisode,
    clearPlaybackStallGuard() {},
    clearPauseOverlayTimer() {},
    releaseStartupAudioGate() {},
    releaseCurrentEngineFsStreamBestEffort() {},
    buildDetailRouteParamsFromPlayer: () => ({}),
    updateLoadingVisibility() {},
    updateMediaSessionPlaybackState() {},
    setControlsVisible() {},
    renderNextEpisodeCard() {},
    resetNextEpisodeCardDismissal() {
      this.cardDismissalReset = true;
    },
    async playNextEpisode(options) {
      this.played.push(options);
      return true;
    },
    ...overrides
  };
  player.navigations = navigations;
  return player;
}

test("an ended episode asks to play the next one instead of leaving", async () => {
  const player = endedPlayer();
  await player.finishNaturalPlaybackEnded();
  assert.equal(player.nextEpisodeEndPromptVisible, true);
  assert.deepEqual(player.navigations, []);

  await player.onNextEpisodeEndPromptContinue();
  assert.equal(player.nextEpisodeEndPromptVisible, false);
  assert.equal(player.played.length, 1);
  assert.deepEqual({ ...player.played[0] }, { userInitiated: true, skipCountdown: true });
});

test("Yes shows the card's progress at once and keeps the keys from the ended video", async () => {
  const player = endedPlayer({
    async playNextEpisode() {
      this.nextEpisodeLaunching = true;
      this.launchingSeen = this.isNextEpisodeEndPromptLaunching();
      return true;
    }
  });
  await player.finishNaturalPlaybackEnded();
  assert.equal(player.isNextEpisodeEndPromptLaunching(), false);
  await player.onNextEpisodeEndPromptContinue();
  assert.equal(player.cardDismissalReset, true);
  assert.equal(player.launchingSeen, true);
  // A failed launch hands the keys back.
  player.nextEpisodeLaunching = false;
  assert.equal(player.isNextEpisodeEndPromptLaunching(), false);
});

test("No returns to the details like before", async () => {
  const player = endedPlayer();
  await player.finishNaturalPlaybackEnded();
  player.onNextEpisodeEndPromptReturn();
  assert.equal(player.nextEpisodeEndPromptVisible, false);
  assert.deepEqual(player.navigations, ["detail"]);
});

test("autoplay that could not start falls back to the prompt", async () => {
  const player = endedPlayer({
    settings: { autoplayNextEpisode: true },
    // The file ended before the player's natural-end threshold.
    hasPlaybackReachedNaturalEnd: () => false
  });
  await player.finishNaturalPlaybackEnded();
  assert.equal(player.nextEpisodeEndPromptVisible, true);
  assert.deepEqual(player.played, []);
});

test("without an aired next episode the player leaves as before", async () => {
  for (const nextEpisode of [null, { ...NEXT, hasAired: false }]) {
    const player = endedPlayer({ nextEpisode });
    await player.finishNaturalPlaybackEnded();
    assert.equal(player.nextEpisodeEndPromptVisible, false);
    assert.deepEqual(player.navigations, ["detail"]);
  }
});
