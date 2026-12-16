// Runtime settings a device keeps for itself (same keys as local.properties),
// stored under nuvioRuntimeEnvV1. They fill settings the build left empty, so
// a build made without them still reaches the server this TV is set up for;
// a value bundled at build time always wins.
export const DEVICE_RUNTIME_ENV_KEY = "nuvioRuntimeEnvV1";

function readDeviceRuntimeEnv() {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(DEVICE_RUNTIME_ENV_KEY) || "null");
    if (!stored || typeof stored !== "object") return {};
    return Object.fromEntries(
      Object.entries(stored).filter(
        ([key, value]) => /^[A-Z][A-Z0-9_]*$/.test(key) && typeof value === "string"
      )
    );
  } catch (_) {
    return {};
  }
}

function mergeRuntimeEnv(bundled, device) {
  const merged = { ...device };
  Object.entries(bundled).forEach(([key, value]) => {
    if (String(value ?? "").trim() || !(key in merged)) merged[key] = value;
  });
  return merged;
}

const runtimeEnv = mergeRuntimeEnv(globalThis.__NUVIO_ENV__ || {}, readDeviceRuntimeEnv());

export const SUPABASE_URL = String(runtimeEnv.NUVIO_SUPABASE_URL || "").trim();
export const SUPABASE_ANON_KEY = String(runtimeEnv.NUVIO_SUPABASE_ANON_KEY || "").trim();
export const SUPABASE_FALLBACK_URL = String(runtimeEnv.NUVIO_SUPABASE_FALLBACK_URL || "").trim();
export const TV_LOGIN_WEB_BASE_URL = String(
  runtimeEnv.TV_LOGIN_WEB_BASE_URL || "https://nuvio.tv/tv-login"
).trim();
export const DEVICE_LOGIN_WEB_BASE_URL = String(
  runtimeEnv.DEVICE_LOGIN_WEB_BASE_URL || "https://nuvio.tv/link"
).trim();
export const YOUTUBE_PROXY_URL = String(
  runtimeEnv.YOUTUBE_PROXY_URL || "youtube-proxy.html"
).trim();
export const TRAILER_API_URL = String(runtimeEnv.TRAILER_API_URL || "").trim();
export const PARENTAL_GUIDE_API_URL = "https://api.tiffara.com/";
export const INTRODB_API_URL = String(
  runtimeEnv.INTRODB_API_URL || "https://api.introdb.app/"
).trim();
export const IMDB_RATINGS_API_BASE_URL = String(runtimeEnv.IMDB_RATINGS_API_BASE_URL || "").trim();
export const MDBLIST_API_BASE_URL = String(
  runtimeEnv.MDBLIST_API_BASE_URL || "https://api.mdblist.com/"
).trim();
export const MDBLIST_CLIENT_ID = String(runtimeEnv.MDBLIST_CLIENT_ID || "").trim();
export const AVATAR_PUBLIC_BASE_URL = String(runtimeEnv.AVATAR_PUBLIC_BASE_URL || "").trim();
export const UNIQUE_CONTRIBUTIONS_BASE_URL = String(
  runtimeEnv.UNIQUE_CONTRIBUTIONS_BASE_URL || ""
).trim();
// Full contributors URL, as NuvioMobile's CONTRIBUTIONS_URL (login/contributions format).
export const CONTRIBUTIONS_URL = String(runtimeEnv.CONTRIBUTIONS_URL || "").trim();
export const SUPPORTERS_API_BASE_URL = String(
  runtimeEnv.SUPPORTERS_API_BASE_URL || "https://nuvio.tv/"
).trim();
export const SUPPORT_URL = String(runtimeEnv.SUPPORT_URL || "https://nuvio.tv/support").trim();
export const SPONSOR_NAMES = String(runtimeEnv.SPONSOR_NAMES || "").trim() || "ragmehos.";
export const TMDB_API_KEY = String(runtimeEnv.TMDB_API_KEY || "").trim();
export const TRAKT_CLIENT_ID = String(runtimeEnv.TRAKT_CLIENT_ID || "").trim();
export const TRAKT_CLIENT_SECRET = String(runtimeEnv.TRAKT_CLIENT_SECRET || "").trim();
export const TRAKT_API_URL = "https://api.trakt.tv/";
export const TRAKT_REDIRECT_URI = "urn:ietf:wg:oauth:2.0:oob";
export const SIMKL_CLIENT_ID = String(runtimeEnv.SIMKL_CLIENT_ID || "").trim();
export const SIMKL_API_URL = "https://api.simkl.com";
export const SIMKL_APP_NAME = String(runtimeEnv.SIMKL_APP_NAME || "nuvio").trim() || "nuvio";
export const ANISKIP_API_URL = String(
  runtimeEnv.ANISKIP_API_URL || "https://api.aniskip.com/v2/"
).trim();
export const ANIME_SKIP_API_URL = String(
  runtimeEnv.ANIME_SKIP_API_URL || "https://api.anime-skip.com/"
).trim();
export const PREMIUMIZE_CLIENT_ID = String(runtimeEnv.PREMIUMIZE_CLIENT_ID || "").trim();
// The GitHub account whose releases this build is (fork builds set their own).
export const RELEASE_OWNER = String(runtimeEnv.GITHUB_OWNER || "").trim() || "NuvioMedia";
