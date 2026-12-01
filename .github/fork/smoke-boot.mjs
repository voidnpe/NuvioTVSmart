#!/usr/bin/env node
// Boot smoke test: starts a packaged Tizen build the way a TV does after a
// first install (Chromium 120, empty storage, no account) and passes when the
// profile picker or the Home shell is on screen and no script threw on the
// way. Nothing outside the package is reachable, so add-ons, the backend and
// the network cannot change the result.
//
//   npm run smoke:boot [-- package.wgt]      (default: the newest *.wgt here)
//
//   SMOKE_CHROME_BIN  a Chromium 120 binary to use instead of downloading
//                     Chrome for Testing into .cache/
//   SMOKE_TIMEOUT_MS  how long the shell may take to appear (default 30000)

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The checkout under test: a topic branch is tested with this file from the
// fork branch, so nothing is looked up next to the script.
const rootDir = process.cwd();

// The TV's Chromium (Tizen 9), from Chrome for Testing.
// Known limit: linux x64 only (CI and the development machines); elsewhere
// SMOKE_CHROME_BIN names the browser (not CHROME_BIN: GitHub runners set it
// to their own Chrome).
const CHROME_VERSION = "120.0.6099.5";
const CHROME_URL = `https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-headless-shell-linux64.zip`;
const CHROME_SHA256 = "441049d0ad013c53d1332f7d8c478d77e310caae052b340d180b6c673eb967f4";
const USER_AGENT = `Mozilla/5.0 (SMART-TV; LINUX; Tizen 9.0) AppleWebKit/537.36 (KHTML, like Gecko) ${CHROME_VERSION}/9.0 TV Safari/537.36`;

const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS) || 30000;
// After the shell shows, the time late startup work gets to throw.
const SETTLE_MS = 2000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function newestPackage() {
  const packages = readdirSync(rootDir)
    .filter((name) => name.endsWith(".wgt"))
    .map((name) => path.join(rootDir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!packages.length) throw new Error("No .wgt here: run `npm run package:tizen` first");
  return packages[0];
}

async function chromeBinary() {
  if (process.env.SMOKE_CHROME_BIN) return process.env.SMOKE_CHROME_BIN;
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Set SMOKE_CHROME_BIN to a Chromium 120 binary on this platform");
  }
  const dir = path.join(rootDir, ".cache", `chrome-for-testing-${CHROME_VERSION}`);
  const binary = path.join(dir, "chrome-headless-shell-linux64", "chrome-headless-shell");
  if (existsSync(binary)) return binary;
  const response = await fetch(CHROME_URL);
  if (!response.ok) throw new Error(`Chrome download failed: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== CHROME_SHA256) throw new Error(`Chrome download has sha256 ${digest}`);
  mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, "chrome.zip");
  writeFileSync(zip, archive);
  execFileSync("unzip", ["-q", "-o", zip, "-d", dir]);
  rmSync(zip);
  return binary;
}

// What the page shows, read in the page: the first-launch sign-in screen is
// left the way a person without an account leaves it ("continue" as guest).
function probe() {
  const shown = (id) => {
    const screen = document.getElementById(id);
    return Boolean(screen && screen.style.display === "block" && screen.childElementCount);
  };
  const failure = document.getElementById("nuvio-boot-error");
  if (failure) return `failed: ${failure.textContent.replace(/\s+/g, " ").trim()}`;
  if (!document.getElementById("app") && /failed to start/.test(document.body.textContent)) {
    return `failed: ${document.body.textContent.replace(/\s+/g, " ").trim()}`;
  }
  if (shown("profileSelection")) return "profile picker";
  if (shown("home") && document.querySelector("#home .home-shell")) return "Home";
  const guest = document.getElementById("qr-back-btn");
  if (shown("account") && guest && !window.__smokeGuestContinue) {
    window.__smokeGuestContinue = true;
    guest.click();
  }
  return "";
}

function describeException({ exceptionDetails: details }) {
  const text = details.exception?.description || details.text;
  return `${text} (${details.url || "page"}:${details.lineNumber}:${details.columnNumber})`;
}

async function run(packagePath) {
  const workDir = mkdtempSync(path.join(tmpdir(), "nuvio-smoke-"));
  const appDir = path.join(workDir, "app");
  execFileSync("unzip", ["-q", packagePath, "-d", appDir]);
  const chrome = spawn(
    await chromeBinary(),
    [
      // The runner's kernel does not let a downloaded Chromium build its
      // sandbox; the only page loaded is the package under test.
      "--no-sandbox",
      "--remote-debugging-port=0",
      `--user-data-dir=${path.join(workDir, "profile")}`,
      "--window-size=1920,1080",
      `--user-agent=${USER_AGENT}`,
      // A packaged app is a file:// page that reads its own files.
      "--allow-file-access-from-files",
      // No name resolves: every request leaving the package fails at once.
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "about:blank"
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  try {
    const port = await new Promise((resolve, reject) => {
      let output = "";
      chrome.stderr.on("data", (chunk) => {
        output += chunk;
        const match = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(output);
        if (match) resolve(match[1]);
      });
      chrome.on("exit", () => reject(new Error(`Chromium did not start:\n${output}`)));
    });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const socket = new WebSocket(
      targets.find((target) => target.type === "page").webSocketDebuggerUrl
    );
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error("No DevTools connection"));
    });
    let lastId = 0;
    const replies = new Map();
    // Uncaught errors and unhandled rejections both arrive as exceptionThrown.
    const exceptions = [];
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) replies.get(message.id)?.(message);
      else if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(describeException(message.params));
      }
    };
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        replies.set(++lastId, resolve);
        socket.send(JSON.stringify({ id: lastId, method, params }));
      });

    await send("Runtime.enable");
    const startedAt = Date.now();
    await send("Page.navigate", { url: pathToFileURL(path.join(appDir, "index.html")).href });
    let shown = "";
    while (!shown && !exceptions.length && Date.now() - startedAt < timeoutMs) {
      await sleep(100);
      const reply = await send("Runtime.evaluate", {
        expression: `(${probe})()`,
        returnByValue: true
      });
      shown = reply.result?.result?.value || "";
    }
    const tookMs = Date.now() - startedAt;
    if (shown && !shown.startsWith("failed: ")) await sleep(SETTLE_MS);

    if (exceptions.length) return `the app threw:\n  ${exceptions.join("\n  ")}`;
    if (shown.startsWith("failed: ")) return `the app showed its startup error: ${shown.slice(8)}`;
    if (!shown) return `neither the profile picker nor Home was shown within ${timeoutMs} ms`;
    console.log(`Boot smoke test passed: ${shown} shown after ${tookMs} ms, nothing thrown`);
    return "";
  } finally {
    chrome.kill();
    await new Promise((resolve) =>
      chrome.exitCode === null ? chrome.on("exit", resolve) : resolve()
    );
    rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const packagePath = path.resolve(process.argv[2] || newestPackage());
const failure = await run(packagePath);
if (failure) {
  console.error(`Boot smoke test failed for ${path.basename(packagePath)}: ${failure}`);
  process.exit(1);
}
