// Run in plain Node so jsdom cannot replace browser-protocol primitives.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [browser, file, widthText, heightText] = process.argv.slice(2);
const width = Number(widthText);
const height = Number(heightText);
if (!browser || !file || !Number.isInteger(width) || !Number.isInteger(height)) {
  throw new Error("Expected browser, fixture, width and height");
}

// Chrome reads NUL-delimited DevTools commands on fd 3 and replies on fd 4.
// Creating our own target avoids racing /json/list during browser startup.
const dir = mkdtempSync(join(tmpdir(), "goodbrief-watchlist-chrome-"));
const child = spawn(browser, ["--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
  "--disable-background-networking", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${dir}`,
  "--remote-debugging-pipe", "about:blank"], { detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
const commands = child.stdio[3];
const replies = child.stdio[4];
const pending = new Map();
// A lifecycle event can arrive before its corresponding Page.navigate reply.
const loads = new Map();
function fixtureLoad(frameId, loaderId) {
  const key = `${frameId}/${loaderId}`;
  if (!loads.has(key)) loads.set(key, Promise.withResolvers());
  return loads.get(key);
}
let nextId = 0;
let buffer = "";
replies.setEncoding("utf8");
replies.on("data", chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const request = pending.get(message.id);
    if (!request) {
      if (message.method === "Page.lifecycleEvent" && message.params.name === "load") {
        fixtureLoad(message.params.frameId, message.params.loaderId).resolve();
      }
      continue;
    }
    pending.delete(message.id);
    if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
    else request.resolve(message.result);
  }
});

function send(method, params = {}, sessionId) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { method, resolve, reject });
    commands.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
}

async function measure() {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send("Page.enable", {}, sessionId);
  await send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId);
  const navigation = await send("Page.navigate", { url: pathToFileURL(file).href }, sessionId);
  if (navigation.errorText) throw new Error(`Fixture navigation failed: ${navigation.errorText}`);
  await fixtureLoad(navigation.frameId, navigation.loaderId).promise;
  const { result } = await send("Runtime.evaluate", {
    expression: "document.body && document.body.getAttribute('data-measurement')",
    returnByValue: true,
  }, sessionId);
  if (typeof result.value !== "string" || !result.value) throw new Error("Fixture did not report actual layout measurements");
  return result.value;
}

let timer;
const closed = new Promise(resolve => child.once("close", resolve));
try {
  const failed = new Promise((_, reject) => {
    commands.once("error", reject);
    replies.once("error", reject);
    child.once("error", reject);
    child.once("exit", code => reject(new Error(`Chrome exited before layout measurement (status ${code})`)));
    timer = setTimeout(() => reject(new Error("Chrome layout measurement timed out")), 25_000);
  });
  process.stdout.write(await Promise.race([measure(), failed]));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  if (child.pid && child.exitCode === null) {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
  }
  await closed;
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
