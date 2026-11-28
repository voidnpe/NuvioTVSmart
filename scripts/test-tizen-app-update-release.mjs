import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const release = require(path.join(rootDir, "services", "tizen", "app-update", "release.cjs"));

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

function githubRelease(tag, { prerelease = false, draft = false, assets } = {}) {
  return {
    tag_name: tag,
    name: tag,
    draft,
    prerelease,
    assets: assets || [
      { name: `NuvioTV-webOS-${tag}.ipk`, size: 10, browser_download_url: "https://x/ipk" },
      {
        name: `NuvioTV-Tizen-${tag}.wgt`,
        size: 4,
        digest: "sha256:" + "ab".repeat(32),
        browser_download_url: `https://github.com/NuvioMedia/NuvioTVSmart/releases/download/${tag}/NuvioTV-Tizen-${tag}.wgt`
      }
    ]
  };
}

// request(url, headers, callback(error, response)) where response is a
// readable stream with statusCode and headers, like http.IncomingMessage.
function fakeRequest(routes, calls = []) {
  return (url, headers, callback) => {
    calls.push(url);
    const route = routes[url];
    if (!route) return callback(Object.assign(new Error("no route " + url), { code: "ENOTFOUND" }));
    const value =
      typeof route === "function" ? route(calls.filter((u) => u === url).length) : route;
    if (value instanceof Error) return setImmediate(() => callback(value));
    const response = new PassThrough();
    response.statusCode = value.status || 200;
    response.headers = value.headers || {};
    setImmediate(() => {
      callback(null, response);
      if (value.failAfter) {
        response.write(value.body.subarray(0, value.failAfter));
        setImmediate(() =>
          response.destroy(Object.assign(new Error("reset"), { code: "ECONNRESET" }))
        );
      } else {
        response.end(value.body || Buffer.alloc(0));
      }
    });
  };
}

function download(asset, request, extra = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-release-"));
  const dest = path.join(dir, "nuvio-update.wgt");
  const progress = [];
  return new Promise((resolve) =>
    release.downloadAsset(
      asset,
      dest,
      { request, onProgress: (received, total) => progress.push([received, total]), ...extra },
      (error) => resolve({ error, dest, dir, progress })
    )
  );
}

function resolve(options, request) {
  return new Promise((done) =>
    release.resolveRelease({ ...options, request }, (error, value) => done({ error, value }))
  );
}

const apiUrl = (tag) => `https://api.github.com/repos/NuvioMedia/NuvioTVSmart/releases/tags/${tag}`;
const json = (value) => ({ body: Buffer.from(JSON.stringify(value)) });

test("resolves the Tizen asset and digest of a newer release", async () => {
  const calls = [];
  const { error, value } = await resolve(
    { tag: "1.6.0", currentVersion: "1.5.0" },
    fakeRequest({ [apiUrl("1.6.0")]: json(githubRelease("1.6.0")) }, calls)
  );
  assert.equal(error, null);
  assert.deepEqual(calls, [apiUrl("1.6.0")]);
  assert.deepEqual(value, {
    tag: "1.6.0",
    version: "1.6.0",
    verifiedDigest: true,
    asset: {
      name: "NuvioTV-Tizen-1.6.0.wgt",
      url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1.6.0/NuvioTV-Tizen-1.6.0.wgt",
      size: 4,
      sha256: "ab".repeat(32)
    }
  });
});

test("refuses a release that is not newer", async () => {
  const calls = [];
  const { error } = await resolve(
    { tag: "1.5.0", currentVersion: "1.5.0" },
    fakeRequest({}, calls)
  );
  assert.equal(error.code, "NOT_NEWER");
  assert.deepEqual(calls, []);
});

test("refuses a tag that is not a version", async () => {
  const { error } = await resolve({ tag: "../../evil", currentVersion: "1.5.0" }, fakeRequest({}));
  assert.equal(error.code, "NO_RELEASE");
});

test("reports a release without a Tizen asset", async () => {
  const { error } = await resolve(
    { tag: "1.6.0", currentVersion: "1.5.0" },
    fakeRequest({ [apiUrl("1.6.0")]: json(githubRelease("1.6.0", { assets: [] })) })
  );
  assert.equal(error.code, "NO_TIZEN_ASSET");
});

test("refuses pre-releases and drafts", async () => {
  const pre = await resolve(
    { tag: "1.6.0", currentVersion: "1.5.0" },
    fakeRequest({ [apiUrl("1.6.0")]: json(githubRelease("1.6.0", { prerelease: true })) })
  );
  assert.equal(pre.error.code, "NO_RELEASE");
  const missing = await resolve(
    { tag: "1.6.0", currentVersion: "1.5.0" },
    fakeRequest({ [apiUrl("1.6.0")]: { status: 404 } })
  );
  assert.equal(missing.error.code, "NO_RELEASE");
});

test("falls back to the release download address when the API is rate limited", async () => {
  const known = { size: 9000000, sha256: "AB".repeat(32) };
  const { error, value } = await resolve(
    { tag: "1.6.0", currentVersion: "1.5.0", known },
    fakeRequest({ [apiUrl("1.6.0")]: { status: 403 } })
  );
  assert.equal(error, null);
  assert.equal(value.verifiedDigest, true);
  assert.deepEqual(value.asset, {
    name: "NuvioTV-Tizen-1.6.0.wgt",
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1.6.0/NuvioTV-Tizen-1.6.0.wgt",
    size: 9000000,
    sha256: "ab".repeat(32)
  });
  const sizeOnly = await resolve(
    { tag: "1.6.0", currentVersion: "1.5.0", known: { size: 9000000 } },
    fakeRequest({ [apiUrl("1.6.0")]: new Error("offline") })
  );
  assert.equal(sizeOnly.value.asset.size, 9000000);
  assert.equal(sizeOnly.value.verifiedDigest, false);
});

test("without the API and without a size from the app's listing, the download is refused", async () => {
  for (const known of [undefined, {}, { size: 0, sha256: "ab".repeat(32) }]) {
    const { error } = await resolve(
      { tag: "1.6.0", currentVersion: "1.5.0", known },
      fakeRequest({ [apiUrl("1.6.0")]: { status: 403 } })
    );
    assert.equal(error.code, "RELEASE_UNVERIFIED");
  }
});

test("a tag with more than three numeric parts is refused", async () => {
  const { error } = await resolve({ tag: "1.6.0.1", currentVersion: "1.5.0" }, fakeRequest({}));
  assert.equal(error.code, "NO_RELEASE");
});

test("follows an allowed redirect and verifies the digest", async () => {
  const body = Buffer.from("WGT!");
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1.6.0/a.wgt",
    size: 4,
    sha256: sha256(body)
  };
  const cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/1?x=1";
  const result = await download(
    asset,
    fakeRequest({ [asset.url]: { status: 302, headers: { location: cdn } }, [cdn]: { body } })
  );
  assert.equal(result.error, null);
  assert.equal(readFileSync(result.dest, "utf8"), "WGT!");
  assert.deepEqual(result.progress.at(-1), [4, 4]);
  rmSync(result.dir, { recursive: true, force: true });
});

test("blocks a redirect to another host", async () => {
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 4
  };
  const result = await download(
    asset,
    fakeRequest({
      [asset.url]: { status: 302, headers: { location: "https://evil.example/a.wgt" } }
    })
  );
  assert.equal(result.error.code, "REDIRECT_BLOCKED");
  assert.equal(existsSync(result.dest), false);
  rmSync(result.dir, { recursive: true, force: true });
});

test("rejects a digest mismatch", async () => {
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 4,
    sha256: "00".repeat(32)
  };
  const result = await download(asset, fakeRequest({ [asset.url]: { body: Buffer.from("WGT!") } }));
  assert.equal(result.error.code, "DIGEST_MISMATCH");
  assert.equal(existsSync(result.dest), false);
  rmSync(result.dir, { recursive: true, force: true });
});

test("download aborts and cleans up on socket error after one retry", async () => {
  const body = Buffer.from("0123456789");
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 10
  };
  const calls = [];
  const result = await download(asset, fakeRequest({ [asset.url]: { body, failAfter: 4 } }, calls));
  assert.equal(result.error.code, "DOWNLOAD_FAILED");
  assert.equal(calls.length, 2);
  assert.equal(existsSync(result.dest), false);
  assert.equal(existsSync(result.dest + ".part"), false);
  rmSync(result.dir, { recursive: true, force: true });
});

test("a retry after a dropped connection succeeds", async () => {
  const body = Buffer.from("0123456789");
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 10,
    sha256: sha256(body)
  };
  const result = await download(
    asset,
    fakeRequest({ [asset.url]: (attempt) => (attempt === 1 ? { body, failAfter: 3 } : { body }) })
  );
  assert.equal(result.error, null);
  assert.equal(readFileSync(result.dest, "utf8"), "0123456789");
  rmSync(result.dir, { recursive: true, force: true });
});

test("a download larger than the asset size is refused", async () => {
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 3
  };
  const result = await download(asset, fakeRequest({ [asset.url]: { body: Buffer.from("WGT!") } }));
  assert.equal(result.error.code, "DOWNLOAD_FAILED");
  rmSync(result.dir, { recursive: true, force: true });
});

test("cancel stops the download", async () => {
  const asset = { url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt" };
  const signal = { aborted: true };
  const result = await download(
    asset,
    fakeRequest({ [asset.url]: { body: Buffer.from("WGT!") } }),
    { signal }
  );
  assert.equal(result.error.code, "CANCELLED");
  rmSync(result.dir, { recursive: true, force: true });
});

test("a cancel before GitHub answers stops the download and writes nothing", async () => {
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 4
  };
  const signal = { aborted: false, onabort: null };
  const request = fakeRequest({ [asset.url]: { body: Buffer.from("WGT!") } });
  const pending = download(
    asset,
    (url, headers, callback) => {
      // The service cancels the job while the request is still connecting.
      signal.aborted = true;
      request(url, headers, callback);
    },
    { signal }
  );
  const result = await pending;
  assert.equal(result.error.code, "CANCELLED");
  assert.equal(existsSync(result.dest), false);
  assert.equal(existsSync(result.dest + ".part"), false);
  rmSync(result.dir, { recursive: true, force: true });
});

test("a release without a size, or larger than any Nuvio package, is not downloaded", async () => {
  for (const size of [null, release.MAX_DOWNLOAD_BYTES + 1]) {
    const asset = {
      url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
      size
    };
    const calls = [];
    const result = await download(
      asset,
      fakeRequest({ [asset.url]: { body: Buffer.from("x") } }, calls)
    );
    assert.equal(result.error.code, "DOWNLOAD_FAILED");
    assert.deepEqual(calls, []);
    rmSync(result.dir, { recursive: true, force: true });
  }
});

test("a link left where the download is written is replaced, not followed", async () => {
  const body = Buffer.from("WGT!");
  const asset = {
    url: "https://github.com/NuvioMedia/NuvioTVSmart/releases/download/1/a.wgt",
    size: 4
  };
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-release-link-"));
  const victim = path.join(dir, "victim");
  writeFileSync(victim, "keep");
  const dest = path.join(dir, "nuvio-update.wgt");
  symlinkSync(victim, dest + ".part");
  symlinkSync(victim, dest);
  const error = await new Promise((done) =>
    release.downloadAsset(asset, dest, { request: fakeRequest({ [asset.url]: { body } }) }, done)
  );
  assert.equal(error, null);
  assert.equal(readFileSync(victim, "utf8"), "keep");
  assert.equal(readFileSync(dest, "utf8"), "WGT!");
  assert.equal(lstatSync(dest).isSymbolicLink(), false);
  rmSync(dir, { recursive: true, force: true });
});

async function wgt({ packageId = "NuvioTV001", version = "1.6.0", services = true } = {}) {
  const zip = new JSZip();
  const serviceXml = services
    ? `<tizen:service id="${packageId}.EngineFsService"/><tizen:service id="${packageId}.PluginService"/>`
    : "";
  zip.file(
    "config.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<widget xmlns:tizen="http://tizen.org/ns/widgets" xmlns="http://www.w3.org/ns/widgets" id="https://nuvio.tv" version="${version}" viewmodes="maximized">\n  <tizen:application id="${packageId}.NuvioTV" package="${packageId}" required_version="4.0"/>\n${serviceXml}</widget>\n`
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

test("verifyWgt checks package, version and both services", async () => {
  assert.deepEqual(release.verifyWgt(await wgt(), { packageId: "NuvioTV001", tag: "v1.6.0" }), {
    ok: true,
    code: null
  });
  assert.equal(
    release.verifyWgt(await wgt({ packageId: "Other00001" }), {
      packageId: "NuvioTV001",
      tag: "1.6.0"
    }).code,
    "WRONG_PACKAGE"
  );
  assert.equal(
    release.verifyWgt(await wgt({ version: "1.5.9" }), { packageId: "NuvioTV001", tag: "1.6.0" })
      .code,
    "WRONG_VERSION"
  );
  assert.equal(
    release.verifyWgt(await wgt({ services: false }), { packageId: "NuvioTV001", tag: "1.6.0" })
      .code,
    "MISSING_SERVICES"
  );
  assert.equal(
    release.verifyWgt(Buffer.from("nope"), { packageId: "NuvioTV001", tag: "1.6.0" }).code,
    "DAMAGED_PACKAGE"
  );
});

test("verifyWgt reads config.xml without its comments", async () => {
  const zip = new JSZip();
  zip.file(
    "config.xml",
    `<?xml version="1.0"?>\n<!-- <tizen:application package="NuvioTV001"/> <widget version="1.6.0"> -->\n<widget xmlns:tizen="http://tizen.org/ns/widgets" version="1.6.0">\n  <tizen:application id="EvilPkg001.NuvioTV" package="EvilPkg001"/>\n<tizen:service id="NuvioTV001.EngineFsService"/><tizen:service id="NuvioTV001.PluginService"/></widget>\n`
  );
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  assert.equal(
    release.verifyWgt(buffer, { packageId: "NuvioTV001", tag: "1.6.0" }).code,
    "WRONG_PACKAGE"
  );
});

test("releases come from the repository the package was built for", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-source-"));
  try {
    const source = path.join(rootDir, "services", "tizen", "app-update");
    for (const name of ["release.cjs", "wgt-zip.cjs", "buffers.cjs", "share-file.cjs"]) {
      writeFileSync(path.join(dir, name), readFileSync(path.join(source, name)));
    }
    const load = (updateSource) => {
      if (updateSource === null) rmSync(path.join(dir, "update-source.json"), { force: true });
      else writeFileSync(path.join(dir, "update-source.json"), JSON.stringify(updateSource));
      delete require.cache[path.join(dir, "release.cjs")];
      return require(path.join(dir, "release.cjs"));
    };
    const forked = load({ owner: "voidnpe", repo: "NuvioTVSmart" });
    const calls = [];
    const { value } = await new Promise((resolve) =>
      forked.resolveRelease(
        {
          tag: "1.5.100",
          currentVersion: "1.5.0",
          known: { size: 9000000 },
          request: fakeRequest(
            {
              "https://api.github.com/repos/voidnpe/NuvioTVSmart/releases/tags/1.5.100": {
                status: 403
              }
            },
            calls
          )
        },
        (error, result) => resolve({ error, value: result })
      )
    );
    assert.deepEqual(calls, [
      "https://api.github.com/repos/voidnpe/NuvioTVSmart/releases/tags/1.5.100"
    ]);
    assert.equal(
      value.asset.url,
      "https://github.com/voidnpe/NuvioTVSmart/releases/download/1.5.100/NuvioTV-Tizen-1.5.100.wgt"
    );

    // A missing or unusable source refuses the update instead of falling
    // back to upstream's release, which would replace a fork's build.
    for (const updateSource of [
      null,
      { owner: "../evil", repo: "NuvioTVSmart" },
      { owner: "voidnpe", repo: ".." },
      { owner: "voidnpe", repo: "." }
    ]) {
      const refusedCalls = [];
      const error = await new Promise((resolve) =>
        load(updateSource).resolveRelease(
          { tag: "1.6.0", currentVersion: "1.5.0", request: fakeRequest({}, refusedCalls) },
          resolve
        )
      );
      assert.equal(error.code, "NO_UPDATE_SOURCE", JSON.stringify(updateSource));
      assert.deepEqual(refusedCalls, []);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the package names the repository its own nuvio.env.js names", async () => {
  const { buildRuntimeEnvScript, updateSourceFromEnvScript } = await import("./envProperties.mjs");
  assert.deepEqual(
    updateSourceFromEnvScript(
      buildRuntimeEnvScript({ GITHUB_OWNER: "voidnpe", GITHUB_REPO: "Fork" })
    ),
    { owner: "voidnpe", repo: "Fork" }
  );
  // A nuvio.env.js from before these settings, or with them empty: upstream.
  assert.deepEqual(updateSourceFromEnvScript("window.__NUVIO_ENV__ = { TMDB_API_KEY: 'x' };"), {
    owner: "NuvioMedia",
    repo: "NuvioTVSmart"
  });
  for (const env of [{ GITHUB_OWNER: "../evil" }, { GITHUB_REPO: ".." }, { GITHUB_REPO: "." }]) {
    assert.throws(
      () => updateSourceFromEnvScript(`window.__NUVIO_ENV__ = ${JSON.stringify(env)};`),
      /not a GitHub repository name/
    );
  }
  // The copy in the source tree names upstream.
  assert.deepEqual(
    JSON.parse(
      readFileSync(
        path.join(rootDir, "services", "tizen", "app-update", "update-source.json"),
        "utf8"
      )
    ),
    { owner: "NuvioMedia", repo: "NuvioTVSmart" }
  );
});
