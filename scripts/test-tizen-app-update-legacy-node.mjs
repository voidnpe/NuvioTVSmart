import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import urlModule from "node:url";
import vm from "node:vm";

// The self-update modules run in the Tizen 5.5 Web Service, Node 4.4.3: no
// Buffer.alloc/from, no WHATWG URL in the url module, no
// crypto.generateKeyPairSync, and ES5 syntax plus little more.
const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appUpdateDir = path.join(rootDir, "services", "tizen", "app-update");
const fixtureDir = path.join(rootDir, "scripts", "fixtures", "tizen-app-update");

function serviceFiles() {
  const files = readdirSync(appUpdateDir)
    .filter((name) => name.endsWith(".cjs"))
    .map((name) => path.join(appUpdateDir, name));
  return files.concat([path.join(appUpdateDir, "helper", "service.cjs")]);
}

function LegacyBuffer(value, encoding) {
  return typeof value === "number" ? Buffer.alloc(value) : Buffer.from(value, encoding);
}
LegacyBuffer.concat = Buffer.concat;
LegacyBuffer.byteLength = Buffer.byteLength;
LegacyBuffer.isBuffer = Buffer.isBuffer;
LegacyBuffer.prototype = Buffer.prototype;

const legacyCrypto = { ...require("node:crypto") };
delete legacyCrypto.generateKeyPairSync;
const legacyBuiltins = {
  url: { parse: urlModule.parse, resolve: urlModule.resolve },
  crypto: legacyCrypto
};

// Loads the service modules in a context that looks like Node 4.4.3.
function legacyLoader() {
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const wrapper = vm.runInNewContext(
      `(function (exports, require, module, __filename, __dirname) {\n${readFileSync(filename, "utf8")}\n})`,
      { Buffer: LegacyBuffer, console, process, setTimeout, clearTimeout, setImmediate },
      { filename }
    );
    const localRequire = (id) => {
      if (id.startsWith("./") || id.startsWith("../"))
        return load(path.resolve(path.dirname(filename), id));
      if (Object.prototype.hasOwnProperty.call(legacyBuiltins, id)) return legacyBuiltins[id];
      return require(id);
    };
    wrapper(module.exports, localRequire, module, filename, path.dirname(filename));
    return module.exports;
  }
  return load;
}

test("every self-update module avoids syntax Node 4.4.3 cannot parse", () => {
  for (const file of serviceFiles()) {
    const source = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "");
    const name = path.relative(rootDir, file);
    assert.doesNotMatch(source, /=>/, `${name} uses an arrow function`);
    assert.doesNotMatch(source, /(^|[^\w.])(let|const|class)\s/m, `${name} uses let/const/class`);
    assert.doesNotMatch(source, /`/, `${name} uses a template literal`);
    assert.doesNotMatch(source, /\.\.\.[\w([]/, `${name} uses spread or rest`);
    assert.doesNotMatch(source, /\basync\b|\bawait\b/, `${name} uses async/await`);
    assert.doesNotMatch(
      source,
      /\.includes\(|Object\.entries|Object\.values/,
      `${name} uses ES2016+ helpers`
    );
    assert.doesNotMatch(source, /new URL\(/, `${name} uses the WHATWG URL constructor directly`);
  }
});

test("every self-update module loads without Buffer.from, URL and generateKeyPairSync", () => {
  const load = legacyLoader();
  for (const file of serviceFiles())
    assert.doesNotThrow(() => load(file), path.relative(rootDir, file));
});

test("signing still matches the installer on the legacy runtime", () => {
  const load = legacyLoader();
  const { signWgt } = load(path.join(appUpdateDir, "wgt-sign.cjs"));
  const { readPkcs12 } = load(path.join(appUpdateDir, "pkcs12.cjs"));
  const wgtZip = load(path.join(appUpdateDir, "wgt-zip.cjs"));
  const { password } = JSON.parse(readFileSync(path.join(fixtureDir, "identities.json"), "utf8"));
  const identity = {
    author: readPkcs12(readFileSync(path.join(fixtureDir, "author-forge.p12")), password),
    distributor: readPkcs12(readFileSync(path.join(fixtureDir, "distributor-forge.p12")), password)
  };
  const signed = wgtZip.readZip(
    signWgt(readFileSync(path.join(fixtureDir, "signer", "unsigned-widget.bin")), identity)
  );
  const xml = wgtZip
    .inflateEntry(signed.find((entry) => entry.name === "signature1.xml"))
    .toString("utf8");
  assert.equal(xml, readFileSync(path.join(fixtureDir, "signer", "signature1.xml"), "utf8"));
});

test("the service secret is made and written on the legacy runtime", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-legacy-private-"));
  try {
    const packageDir = path.join(dir, "wgt");
    const dataDir = path.join(dir, "apps_rw", "NuvioTV001", "data");
    mkdirSync(packageDir);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      path.join(packageDir, "config.xml"),
      '<widget><tizen:application id="NuvioTV001.NuvioTV" package="NuvioTV001"/></widget>'
    );
    const { createServiceToken } = legacyLoader()(path.join(appUpdateDir, "private-data.cjs"));
    const token = createServiceToken({ packageDir, roots: [path.join(dir, "apps_rw")] });
    assert.match(token, /^[0-9a-f]{32}$/);
    assert.equal(readFileSync(path.join(dataDir, "app-update-token"), "utf8"), token);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Updater refuses Retry without its token on the legacy runtime", () => {
  const load = legacyLoader();
  const { createUpdater } = load(path.join(appUpdateDir, "helper", "service.cjs"));
  const missing = path.join(os.tmpdir(), "nuvio-legacy-no-plan");
  const updater = createUpdater({
    sdb: { packageCommand() {} },
    shareFile: load(path.join(appUpdateDir, "share-file.cjs")),
    paths: {
      plan: path.join(missing, "plan.json"),
      dir: missing,
      result: path.join(missing, "result.json"),
      share: missing,
      staging: missing
    }
  });
  updater.run();
  let status = 0;
  updater.handle(
    { url: "/retry?token=x", method: "POST", headers: {}, socket: { remoteAddress: "127.0.0.1" } },
    {
      writeHead(code) {
        status = code;
      },
      end() {}
    }
  );
  assert.equal(status, 403);
});

test("an identity in the share folder moves into the private folder on the legacy runtime", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nuvio-legacy-identity-"));
  try {
    const packageDir = path.join(dir, "wgt");
    const dataDir = path.join(dir, "apps_rw", "NuvioTV001", "data");
    mkdirSync(packageDir);
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      path.join(packageDir, "config.xml"),
      '<widget><tizen:application id="NuvioTV001.NuvioTV" package="NuvioTV001"/></widget>'
    );
    const sharedFile = path.join(dir, "tizen-signing-identity.json");
    writeFileSync(sharedFile, "IDENTITY");
    const { defaultFiles } = legacyLoader()(path.join(appUpdateDir, "identity.cjs"));
    const files = defaultFiles({ packageDir, roots: [path.join(dir, "apps_rw")], sharedFile });
    assert.equal(files.nuvio, path.join(dataDir, "tizen-signing-identity.json"));
    assert.equal(readFileSync(files.nuvio, "utf8"), "IDENTITY");
    assert.throws(() => readFileSync(sharedFile), { code: "ENOENT" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
