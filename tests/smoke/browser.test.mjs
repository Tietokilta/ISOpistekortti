import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "smokeadmin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "alicepass";

function findChromeBinary() {
  if (process.env.CHROME_BIN) {
    return process.env.CHROME_BIN;
  }
  const candidates = [
    "chromium",
    "google-chrome",
    "google-chrome-stable",
    "chromium-browser",
  ];
  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  for (const name of candidates) {
    for (const dir of pathDirs) {
      const full = path.join(dir, name);
      try {
        fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch {
        // continue searching PATH
      }
    }
  }
  throw new Error(
    `No Chromium/Chrome binary found on PATH (${candidates.join(", ")}); set CHROME_BIN`
  );
}

function pickShortTmpDir() {
  const defaultTmp = os.tmpdir();
  if (defaultTmp.length <= 40) {
    return defaultTmp;
  }
  try {
    fs.accessSync("/tmp", fs.constants.W_OK);
    return "/tmp";
  } catch {
    return defaultTmp;
  }
}

async function launchBrowser() {
  const chromeBin = findChromeBinary();
  const tmpBase = pickShortTmpDir();
  const userDataDir = fs.mkdtempSync(path.join(tmpBase, "iso-chr-"));

  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TMPDIR: tmpBase },
    }
  );

  let stderrBuf = "";
  const wsBrowserUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools URL. stderr:\n${stderrBuf}`));
    }, 15000);

    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    proc.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code=${code}, signal=${signal}):\n${stderrBuf}`));
    });
  });

  const devtoolsUrl = new URL(wsBrowserUrl);
  const targetsRes = await fetch(`http://${devtoolsUrl.host}/json/list`);
  assert.equal(targetsRes.status, 200, "Failed to list Chrome DevTools targets");
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  assert.ok(pageTarget, `Expected a page target, got: ${JSON.stringify(targets)}`);

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", (err) => reject(new Error(`CDP WebSocket error: ${err.message}`)), {
      once: true,
    });
  });

  let nextId = 1;
  const pending = new Map();
  const pageErrors = [];

  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) {
        reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      } else {
        resolve(msg.result);
      }
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      const details = msg.params?.exceptionDetails;
      pageErrors.push(details?.exception?.description || details?.text || JSON.stringify(details));
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Evaluation exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  }

  async function waitFor(expression, description, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await evaluate(expression);
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    const bodyText = await evaluate("document.body ? document.body.innerText : ''");
    throw new Error(
      `Timed out waiting for: ${description}\nPage text:\n${bodyText}\nPage errors:\n${pageErrors.join("\n")}`
    );
  }

  async function clickButton(label, { exact = true } = {}) {
    const clicked = await evaluate(`(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const btn = buttons.find((b) => {
        const text = (b.textContent || '').trim();
        return ${exact ? "text === " + JSON.stringify(label) : "text.includes(" + JSON.stringify(label) + ")"};
      });
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(clicked, true, `Button not found: ${label}`);
  }

  async function typeFormInput(index, value) {
    const focused = await evaluate(`(() => {
      const inputs = document.querySelectorAll('form input');
      const el = inputs[${index}];
      if (!el) return false;
      el.focus();
      return true;
    })()`);
    assert.equal(focused, true, `Form input at index ${index} not found`);
    await send("Input.insertText", { text: value });
  }

  async function close() {
    try {
      ws.close();
    } catch {
      // ignore close errors
    }
    if (!proc.killed) {
      proc.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          proc.kill("SIGKILL");
          resolve();
        }, 3000);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  await send("Page.enable");
  await send("Runtime.enable");

  return { send, evaluate, waitFor, clickButton, typeFormInput, pageErrors, close };
}

async function createSmokeTask(title) {
  const loginRes = await fetch(`${BASE_URL}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD }),
  });
  assert.equal(loginRes.status, 200, "Admin login failed before browser smoke test");
  const cookieHeader = (loginRes.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");

  const taskRes = await fetch(`${BASE_URL}/api/admin/tasks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: cookieHeader,
    },
    body: JSON.stringify({
      title,
      description: "Task created for browser smoke test",
      needs_admin_approval: false,
    }),
  });
  assert.equal(taskRes.status, 201, "Failed to create smoke task");
  return taskRes.json();
}

describe("ISOpistekortti browser UI smoke tests", () => {
  it("renders React frontend, signs up a user, toggles a task across reloads, logs out, and opens Admin Panel", async () => {
    const suffix = Date.now().toString(36).slice(-5);
    const taskTitle = `Browser Task ${suffix}`;
    const browserUser = `ui_${suffix}`;
    const browserPass = "BrowserPass1";

    await createSmokeTask(taskTitle);

    const browser = await launchBrowser();
    try {
      await browser.send("Page.navigate", { url: `${BASE_URL}/` });
      await browser.waitFor(
        `Boolean(document.body?.innerText.includes("Login or create a user"))`,
        "landing login/signup screen"
      );

      // Register a new user via UI
      await browser.clickButton("Create user");
      await browser.waitFor(
        `document.querySelectorAll("form input").length === 4`,
        "registration form inputs"
      );
      await browser.typeFormInput(0, "Browser Smoke User");
      await browser.typeFormInput(1, browserUser);
      await browser.typeFormInput(2, browserPass);
      await browser.typeFormInput(3, browserPass);
      await browser.clickButton("Ok");

      // UserFront renders with tasks and progress bar
      await browser.waitFor(
        `Boolean(document.body?.innerText.includes("Tasks Completed") && document.body?.innerText.includes(${JSON.stringify(taskTitle)}))`,
        "user dashboard with created task"
      );

      // Expand task card and mark it done
      await browser.clickButton(taskTitle, { exact: false });
      await browser.waitFor(
        `Array.from(document.querySelectorAll("button")).some((b) => b.textContent.trim() === "Not done")`,
        "Not done status button"
      );
      await browser.clickButton("Not done");
      await browser.waitFor(
        `Array.from(document.querySelectorAll("button")).some((b) => b.textContent.trim() === "Done")`,
        "Done status button after toggle"
      );

      // Reload page and confirm auth session & task completion persist
      await browser.send("Page.reload", { ignoreCache: true });
      await browser.waitFor(
        `Boolean(document.body?.innerText.includes(${JSON.stringify(taskTitle)}))`,
        "dashboard after reload"
      );
      await browser.clickButton(taskTitle, { exact: false });
      await browser.waitFor(
        `Array.from(document.querySelectorAll("button")).some((b) => b.textContent.trim() === "Done")`,
        "persisted Done status after reload"
      );

      // Logout returns to login landing screen
      await browser.clickButton("Logout");
      await browser.waitFor(
        `Boolean(document.body?.innerText.includes("Login or create a user"))`,
        "login screen after logout"
      );

      // Login as admin and verify Admin Panel renders
      await browser.clickButton("Login");
      await browser.waitFor(
        `document.querySelectorAll("form input").length === 2`,
        "login form inputs"
      );
      await browser.typeFormInput(0, ADMIN_USERNAME);
      await browser.typeFormInput(1, ADMIN_PASSWORD);
      await browser.clickButton("Ok");

      await browser.waitFor(
        `Boolean(document.body?.innerText.includes("Admin Panel") && document.body?.innerText.includes("Accept requested credits"))`,
        "Admin Panel UI"
      );

      assert.deepEqual(
        browser.pageErrors,
        [],
        `Uncaught browser JS errors occurred:\n${browser.pageErrors.join("\n")}`
      );
    } finally {
      await browser.close();
    }
  });
});
