# Deploying PhonetiScope with Docker

One container, everything baked in, **zero paid API dependencies**: Node 22,
the Python 3.12 analysis venv (torch-cpu, faster-whisper, parselmouth),
ffmpeg, espeak-ng, the wav2vec2-espeak alignment model (~1.2 GB) and the
faster-whisper transcription model (~460 MB for `small`, so the image is
~4.5 GB). Persistent state (SQLite DB and per-analysis data) lives in bind
mounts on the host.

Transcription runs **locally on CPU with faster-whisper** — no credentials, no
network at runtime (`HF_HUB_OFFLINE=1`), no per-request cost.

## 1. Prerequisites

- Docker Engine 24+ with BuildKit (or Docker ~28 / compose v2)
- ~7 GB free disk for the image; 4 GB RAM recommended for the default
  `WHISPER_MODEL=small` (2 GB minimum with `WHISPER_MODEL=tiny`)
- Outbound network **for the one-time build only** (pip + npm + HuggingFace
  model downloads). The running container never needs internet.

## 2. Build and run

```bash
docker compose build          # one-time, ~10-20 min (model downloads dominate)
docker compose up -d
curl http://localhost:3000/api/analyses   # -> {"analyses":[]}
```

Open `http://<host>:3000`. After the build, operation is fully offline.

### Choosing a transcription model

The model tier is a build-arg and is baked into the image:

```bash
docker compose build --build-arg WHISPER_MODEL=medium
```

Historical performance measurements from development testing:
CPU-only, int8, single orchestrator run):

| Model | Peak RSS | ASR wall time | RTF | WER vs reference |
|---|---|---|---|---|
| tiny  | ~0.3 GB | ~0.8 s | 0.07 | 0%  |
| base  | ~0.5 GB | ~1.5 s | 0.13 | 0%  |
| small | ~0.8 GB | ~4.5 s | 0.39 | 5.9% |

(RTF = real-time factor, wall time / audio duration; lower is better.
Numbers are from the benchmark run in this repo's history; your VPS CPU will
scale them roughly linearly. Full GLM-vs-faster-whisper comparison —
accuracy, latency, memory, retry semantics — lives in `BENCHMARK.md`.)

Guidance: `small` is the default and handles accented/multi-speaker speech
well. `base` is roughly 3x faster with a third of the memory and was equally
accurate on clean read speech — worth it on small VPS boxes. `medium` can
improve noisy real-world audio but needs ~2 GB RAM for ASR alone.

The runtime env `WHISPER_MODEL` (docker-compose.yml) selects among the models
present in the image cache; to *switch* tiers, rebuild with the matching
build-arg.

## 3. What lives where

| Host path | Container path | Contents |
|---|---|---|
| `./db/` | `/app/db` | `custom.db` — SQLite (analysis index/status rows) |
| `./data/` | `/app/data` | `data/analyses/<id>/` — audio, transcripts, `analysis.json`, figures |

Models are baked into the image at `/app/.cache/huggingface`. To share/upgrade
models without rebuilding, mount a volume over `/app/.cache/huggingface`,
populate it once with `HF_HUB_OFFLINE` unset, then set it back to `1`.

## 4. Language handling

PhonetiScope is tuned for **English (RP)**: transcription defaults to English
(`WHISPER_LANGUAGE=en`), which matches the espeak-ng `en-gb` G2P voice, the
vowel inventory and the Peterson–Barney reference used by the alignment and
measurement stages. The resolved language is stored in `analysis.json`
(`"language"`) and `asr_meta.json`.

For non-English material there are two overrides (they only change the ASR
stage — the phonetic layer stays English-tuned, so IPA/alignment output is
most meaningful for English speech):

- **Per request**: `curl -F file=@audio.wav -F language=de http://<host>:3000/api/analyze`
  — any ISO-639-1 code; `language=auto` or omitting the field both fall back
  to the server default.
- **Server-wide default**: set `WHISPER_LANGUAGE=de` (or `auto` for
  per-recording detection) in `docker-compose.yml`.

## 5. Operations

```bash
docker compose logs -f app                 # server + orchestrator stdout
docker exec -it phonetiscope sh            # shell inside (venv at /app/.venv)
docker compose restart app                 # analyses in flight are killed;
                                           #   they are marked "error" after the
                                           #   staleness watchdog and can be
                                           #   retried from the UI
docker compose up -d --build               # update: rebuild + restart
```

Backup = copy `./db` and `./data`. Restore = copy them back.

## 6. TLS / reverse proxy

The container speaks plain HTTP on port 3000. Put Caddy or nginx in front:

```caddyfile
phonetics.example.com {
  request_body {
    max_size 32MB        # uploads are capped at 25 MB by the app
  }
  reverse_proxy 127.0.0.1:3000
}
```

## 7. Before opening it to other people

The app ships with no auth, no quotas, and a fire-and-forget job model —
fine for you (and a LAN), not for the public internet:

- **Auth**: put basic auth in the proxy, or add NextAuth (it is already a
  dependency) and gate the upload/delete routes.
- **Rate limiting**: the ASR stage now costs CPU instead of API quota; cap
  requests per user at the proxy or in `POST /api/analyze`, and cap how many
  orchestrators may run in parallel.
- **Queueing**: each upload spawns a detached orchestrator process (ASR ~0.8
  GB RAM, alignment ~1.3 GB model in RAM per worker). With many concurrent
  users, front the pipeline with a real job queue (BullMQ/Redis or a DB-backed
  queue) and limit CPU concurrency.
- **Storage**: `data/` is local disk; switch to object storage if you ever
  run more than one replica (SQLite also becomes the limit — swap for
  Postgres).
- **Model updates**: bump the pinned model ids in `Dockerfile` /
  `scripts/phonetics/align.py` / `requirements.txt` together, then
  `docker compose up -d --build`.

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Container exits at start: "models missing from the image cache" | cache not baked (e.g. image built from a partial context) or `WHISPER_MODEL` renamed without rebuild | `docker compose build --build-arg WHISPER_MODEL=small`, keep runtime `WHISPER_MODEL` in sync |
| Upload fails at "transcribing": `No module named faster_whisper` | venv broken/old | `docker compose build --no-cache` (rebuilds venv) |
| "speech recognition returned no text" | audio has no intelligible speech (or wrong `language` forced) | check the recording; try without `-F language=...` |
| ASR slower than expected | `WHISPER_COMPUTE_TYPE` not int8, or CPU starved | keep `int8` on CPU; check `docker stats` |
| Analyses marked "processing interrupted (timed out)" | container stopped mid-run or OOM-killed | check `docker logs`, raise memory limit or use a smaller `WHISPER_MODEL` |
| Slow first ASR after start | model load from page cache | normal (~1-2 s warm for `small`, one-time per orchestrator run) |
| Container unhealthy right after start | DB bind mount unwritable | check ownership of `./db`, `./data` |

## 9. Running on Windows (Docker Desktop)

Yes, the same `docker compose build && docker compose up -d` works on
Windows, with Docker Desktop using the **WSL2 backend** (the default). The
image is linux-x86-64; the host OS only affects the build context and the
bind mounts. Three things to know:

- **Keep the project inside the WSL2 filesystem** (clone it into the distro,
  e.g. `~/phonetiscope`, not `C:\Users\...`). Building and the `./db` +
  `./data` bind mounts are several times faster there, and SQLite avoids the
  file-locking quirks of Windows-drive mounts. Running straight from a
  Windows drive works fine for trying the app out, just slower.
- **Line endings are handled by `.gitattributes`** (LF is forced, so a
  Windows clone cannot break `entrypoint.sh`). If you copy files over
  manually instead of cloning, make sure the shell script keeps LF endings.
- **x86-64 only**: on Windows-on-ARM (Snapdragon) devices the image would
  have to emulate amd64 — torch/CTranslate2 do not run usefully that way.

Give WSL2 at least 4 GB RAM (the default allocation is usually enough):
whisper `small` peaks around 0.8 GB and the wav2vec2 aligner around 1.3 GB
per running analysis.
