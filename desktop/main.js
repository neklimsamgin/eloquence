/**
 * Eloquence — Electron main process.
 *
 * Launch flow:
 *   1. resolve paths (app dir may be read-only; data/db/models then live in
 *      %APPDATA%\Eloquence)
 *   2. first run: download the speech models into the local HF cache via the
 *      bundled python (fetch_models.py), with a progress splash
 *   3. start the bundled Next.js standalone server on 127.0.0.1:4310
 *   4. open the app window (Chromium) pointed at the local server
 *
 * Everything runs on the user's device; the only network access is the
 * one-time model download. Stopping = closing the window (the server and its
 * analysis children are killed with the process tree).
 */

"use strict";

const { app, BrowserWindow, Menu, dialog } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const path = require("path");
const readline = require("readline");
const { readSettingsFile, ensureWritable, buildEnv } = require("./env");

const APP_NAME = "Eloquence";
const BASE_URL = `http://127.0.0.1:${4310}`;

let mainWindow = null;
let splashWin = null;
let serverProc = null;
let fetchProc = null;
let quitting = false;

// ---------------------------------------------------------------- helpers

function logLine(msg) {
  try {
    fs.appendFileSync(
      path.join(globalThis.__eloquenceDataRoot || ".", "eloquence.log"),
      `[${new Date().toISOString()}] ${msg}\n`
    );
  } catch {}
}

function modelsPresent(hfHome) {
  const need = [
    "models--Systran--faster-whisper-base",
    "models--Systran--faster-whisper-small",
    "models--facebook--wav2vec2-lv-60-espeak-cv-ft",
  ];
  return need.every((d) => {
    const p = path.join(hfHome, d);
    try {
      return fs.existsSync(path.join(p, "snapshots")) &&
        fs.readdirSync(path.join(p, "snapshots")).length > 0;
    } catch {
      return false;
    }
  });
}

function setSplash(status, pct, detail) {
  if (!splashWin || splashWin.isDestroyed()) return;
  const js = `window.update(${JSON.stringify(status)}, ${JSON.stringify(pct)}, ${JSON.stringify(detail || "")});`;
  splashWin.webContents.executeJavaScript(js).catch(() => {});
}

function pingOnce(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/analyses`, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitHealth(timeoutMs = 120000) {
  const t0 = Date.now();
  for (;;) {
    if (quitting) return false;
    if (await pingOnce()) return true;
    if (Date.now() - t0 > timeoutMs) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
}

function killTree(proc) {
  if (!proc || proc.killed) return;
  const pid = proc.pid;
  try {
    if (process.platform === "win32") {
      // kill the whole tree: the server may have detached orchestrator
      // grandchildren running python
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
    } else {
      proc.kill("SIGTERM");
    }
  } catch {}
}

function showErrorAndQuit(title, message) {
  dialog.showErrorBox(title, message);
  app.quit();
}

/** Window/taskbar icon (ships in resources/icon.ico when packaged). */
function resolveWindowIcon() {
  try {
    const p = path.join(process.resourcesPath || "", "icon.ico");
    return p && fs.existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------- bootstrap

async function downloadModels(env, paths) {
  return new Promise((resolve, reject) => {
    setSplash("Downloading speech models", 0,
      "one-time, ~2 GB — after this everything runs offline");
    let doneBytes = 0;
    let total = 0;
    fetchProc = spawn(
      paths.python,
      [path.join(paths.appRoot, "scripts", "phonetics", "fetch_models.py")],
      { env, windowsHide: true }
    );
    readline.createInterface({ input: fetchProc.stdout }).on("line", (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.type === "plan") {
        total = m.total || 0;
        setSplash("Downloading speech models", 0,
          `${m.files} files, ${(total / 1e9).toFixed(1)} GB — one-time`);
      } else if (m.type === "chunk") {
        doneBytes = Math.min(doneBytes + (m.delta || 0), Math.max(total - 1, 0));
        if (total > 0) {
          setSplash("Downloading speech models",
            Math.min(99, Math.round((doneBytes / total) * 100)),
            `${(doneBytes / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`);
        }
      } else if (m.type === "file") {
        doneBytes = m.done || doneBytes;
        if (total > 0) {
          setSplash("Downloading speech models",
            Math.min(99, Math.round((doneBytes / total) * 100)),
            `${(doneBytes / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`);
        }
      } else if (m.type === "done") {
        setSplash("Models ready", 100, "starting the app");
      }
    });
    fetchProc.stderr.on("data", (d) => logLine(`[fetch] ${String(d).trim()}`));
    fetchProc.on("error", (e) => {
      fetchProc = null;
      reject(new Error(`model downloader could not start: ${e.message}`));
    });
    fetchProc.on("exit", (code) => {
      fetchProc = null;
      if (code === 0) resolve();
      else reject(new Error("model download failed — check your internet connection and try again"));
    });
  });
}

function startServer(env, paths) {
  serverProc = spawn(paths.node, ["server.js"], {
    cwd: paths.serverDir,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logStream = fs.createWriteStream(paths.serverLog, { flags: "a" });
  serverProc.stdout.pipe(logStream);
  serverProc.stderr.pipe(logStream);
  serverProc.on("error", (e) => {
    serverProc = null;
    showErrorAndQuit(APP_NAME, `Could not start the local analysis server: ${e.message}`);
  });
  serverProc.on("exit", (code) => {
    serverProc = null;
    if (!quitting) {
      showErrorAndQuit(APP_NAME, `The local analysis server stopped unexpectedly (code ${code}). See server.log.`);
    }
  });
}

function createSplash() {
  splashWin = new BrowserWindow({
    width: 520,
    height: 320,
    frame: false,
    resizable: false,
    movable: true,
    show: false,
    backgroundColor: "#0f172a",
    icon: resolveWindowIcon(),
    title: APP_NAME,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splashWin.loadFile(path.join(__dirname, "splash.html"));
  splashWin.once("ready-to-show", () => splashWin.show());
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    backgroundColor: "#f8fafc",
    icon: resolveWindowIcon(),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.loadURL(BASE_URL);
  mainWindow.once("ready-to-show", () => mainWindow.show());
  // keep the product name in the title bar regardless of <title> changes
  mainWindow.on("page-title-updated", (e) => e.preventDefault());
  mainWindow.on("closed", () => { mainWindow = null; });
}

// ----------------------------------------------------------------- main

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    app.setAppUserModelId("com.eloquence.phonetics");

    const appRoot = app.getAppPath();

    // writable data root: the app dir itself if possible, else %APPDATA%
    let dataRoot = appRoot;
    if (!ensureWritable(dataRoot)) {
      dataRoot = path.join(app.getPath("appData"), APP_NAME);
      if (!ensureWritable(dataRoot)) {
        showErrorAndQuit(APP_NAME, `Neither "${appRoot}" nor "${dataRoot}" is writable.`);
        return;
      }
    }
    globalThis.__eloquenceDataRoot = dataRoot;

    const settings = readSettingsFile(path.join(appRoot, "eloquence.env"));
    const { env, paths } = buildEnv({ appRoot, dataRoot, settings });
    env.HF_HUB_OFFLINE = "1"; // cleared temporarily if models must download

    createSplash();
    setSplash("Starting", 5, "preparing the analysis runtime");

    try {
      if (!modelsPresent(paths.hfHome)) {
        delete env.HF_HUB_OFFLINE; // this is the one-time online moment
        await downloadModels(env, paths);
        env.HF_HUB_OFFLINE = "1";
      }
      setSplash("Starting local server", 90, "");
      startServer(env, paths);
      const ok = await waitHealth();
      if (!ok) throw new Error("the local analysis server did not become ready — see server.log in the data folder");
      createMainWindow();
      if (splashWin) { splashWin.close(); splashWin = null; }
    } catch (e) {
      showErrorAndQuit(APP_NAME, String((e && e.message) || e));
    }
  });

  app.on("window-all-closed", () => {
    quitting = true;
    killTree(serverProc);
    killTree(fetchProc);
    app.quit();
  });
  app.on("before-quit", () => {
    quitting = true;
    killTree(serverProc);
    killTree(fetchProc);
  });
  process.on("uncaughtException", (e) => {
    showErrorAndQuit(APP_NAME, `Unexpected error: ${e.message}`);
  });
}
