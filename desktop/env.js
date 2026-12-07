/**
 * Eloquence desktop launcher — environment assembly.
 *
 * Pure Node (no Electron imports) so it can be unit-tested on the build
 * machine. The Electron main process (main.js) calls buildEnv() to produce
 * the environment for the bundled Next.js standalone server and the python
 * analysis runtime.
 */

"use strict";

const fs = require("fs");
const path = require("path");

const PORT = 4310;

/**
 * Parse a simple KEY=VALUE settings file (UTF-8, LF or CRLF; '#' / ';'
 * comments; empty lines ignored). Values may use "quotes". Missing file
 * returns {}.
 */
function readSettingsFile(file) {
  const out = {};
  let text = "";
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch {
    return out;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

/** Probe that a directory is usable (create + write + delete a temp file). */
function ensureWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, ".eloquence-write-test");
    fs.writeFileSync(probe, "x");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Assemble the full server/analysis environment.
 *
 * @param {object} opts
 * @param {string} opts.appRoot    resources/app directory (read-only is OK)
 * @param {string} opts.dataRoot   writable data root (db, data, model cache)
 * @param {Record<string,string>} [opts.settings]  parsed eloquence.env
 * @param {string} [opts.platform] defaults to process.platform (for tests)
 * @returns {{env: Record<string,string>, paths: object}} environment + the
 *   resolved paths (for logging / splash messages).
 */
function buildEnv({ appRoot, dataRoot, settings = {}, platform = process.platform }) {
  const isWin = platform === "win32";
  const join = (...p) => path.join(...p);

  const paths = {
    appRoot,
    dataRoot,
    node: join(appRoot, "runtime", "node", isWin ? "node.exe" : "node"),
    serverDir: join(appRoot, "server"),
    serverJs: join(appRoot, "server", "server.js"),
    python: join(appRoot, "runtime", "python", isWin ? "python.exe" : "python"),
    ffmpeg: join(appRoot, "runtime", "ffmpeg", isWin ? "ffmpeg.exe" : "ffmpeg"),
    ffprobe: join(appRoot, "runtime", "ffmpeg", isWin ? "ffprobe.exe" : "ffprobe"),
    espeak: join(appRoot, "runtime", "espeak-ng", isWin ? "espeak-ng.exe" : "espeak-ng"),
    espeakDataPath: join(appRoot, "runtime", "espeak-ng"),
    db: join(dataRoot, "db", "custom.db"),
    dataDir: join(dataRoot, "data", "analyses"),
    hfHome: join(dataRoot, ".cache", "huggingface"),
    serverLog: join(dataRoot, "server.log"),
  };

  // settings file wins over defaults but never overrides vars the user
  // already set in their real environment
  const env = { ...process.env };
  for (const [k, v] of Object.entries(settings)) {
    if (process.env[k] === undefined) env[k] = v;
  }

  Object.assign(env, {
    NODE_ENV: "production",
    PORT: String(settings.ELOQUENCE_PORT || PORT),
    HOSTNAME: "127.0.0.1", // never expose the analysis server to the network
    PHONETISCOPE_ROOT: appRoot,
    PHONETISCOPE_DATA_DIR: paths.dataDir,
    DATABASE_URL: "file:" + paths.db.split(path.sep).join("/"),
    HF_HOME: paths.hfHome,
    PHONETICS_PYTHON: paths.python,
    PHONETICS_FFMPEG: paths.ffmpeg,
    PHONETICS_FFPROBE: paths.ffprobe,
    ESPEAK_NG_BIN: paths.espeak,
    ESPEAK_DATA_PATH: paths.espeakDataPath,
    MPLBACKEND: "Agg",
    PYTHONIOENCODING: "utf-8",
    PYTHONUNBUFFERED: "1",
  });

  return { env, paths };
}

module.exports = { PORT, readSettingsFile, ensureWritable, buildEnv };
