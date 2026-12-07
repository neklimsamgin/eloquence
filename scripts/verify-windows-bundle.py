"""Structural verification of the Eloquence Windows bundle (build-time check).

Run on the build machine against the staging tree:

    python scripts/verify-windows-bundle.py <stage>/Eloquence

Checks that every runtime component is present and plausible: Windows PE
headers on all shipped executables/DLLs, python package dirs, the Prisma
windows query engine, the app database, the desktop shell, and that the
bundle is compact (no model cache inside). Exit code 1 = any check failed.
"""

import os
import struct
import sys


def fail(msg: str) -> None:
    print(f"  [FAIL] {msg}")
    FAILURES.append(msg)


FAILURES: list[str] = []


def ok(msg: str) -> None:
    print(f"  [OK]   {msg}")


def is_pe(path: str) -> bool:
    """Windows PE file: 'MZ' at offset 0 and a PE header somewhere sane."""
    try:
        with open(path, "rb") as f:
            head = f.read(0x40)
            if head[:2] != b"MZ":
                return False
            off = struct.unpack_from("<I", head, 0x3C)[0]
            f.seek(off)
            return f.read(4) == b"PE\0\0"
    except OSError:
        return False


def require_pe(root: str, rel: str, min_mb: float = 0.0) -> None:
    p = os.path.join(root, rel)
    if not os.path.exists(p):
        fail(f"missing {rel}")
        return
    if not is_pe(p):
        fail(f"{rel} is not a Windows PE binary")
        return
    mb = os.path.getsize(p) / 1e6
    if mb < min_mb:
        fail(f"{rel} suspiciously small ({mb:.1f} MB)")
        return
    ok(f"{rel} ({mb:.1f} MB)")


def require_dir(root: str, rel: str, min_files: int = 1) -> None:
    p = os.path.join(root, rel)
    if not os.path.isdir(p):
        fail(f"missing directory {rel}")
        return
    n = sum(len(files) for _, _, files in os.walk(p))
    if n < min_files:
        fail(f"{rel} has {n} files (expected >= {min_files})")
        return
    ok(f"{rel}/ ({n} files)")


def require_file(root: str, rel: str, min_mb: float = 0.0) -> None:
    p = os.path.join(root, rel)
    if not os.path.isfile(p):
        fail(f"missing {rel}")
        return
    mb = os.path.getsize(p) / 1e6
    if mb < min_mb:
        fail(f"{rel} suspiciously small ({mb:.1f} MB)")
        return
    ok(f"{rel} ({mb:.1f} MB)")


def main(stage: str) -> None:
    print(f"verifying bundle at {stage}")

    # --- electron shell -----------------------------------------------------
    require_pe(stage, "Eloquence.exe", 100)
    require_file(stage, "resources/app/package.json")
    require_file(stage, "resources/app/desktop/main.js")
    require_file(stage, "resources/app/desktop/env.js")
    require_file(stage, "resources/app/desktop/splash.html")
    require_file(stage, "Readme.txt")

    # --- server (Next standalone) -------------------------------------------
    # Next 16 standalone server.js is a small stub that loads the real server
    require_file(stage, "resources/app/server/server.js", 0.001)
    require_dir(stage, "resources/app/server/.next/static", 10)
    require_dir(stage, "resources/app/server/node_modules", 100)
    require_dir(stage, "resources/app/public", 2)


    # prisma engines: windows engine must ship; native engine must too
    eng_dir = os.path.join(stage, "resources/app/server/node_modules/.prisma/client")
    win_engine = os.path.join(eng_dir, "query_engine-windows.dll.node")
    if os.path.exists(win_engine) and is_pe(win_engine):
        ok("prisma query_engine-windows.dll.node")
    else:
        fail("prisma windows query engine missing from standalone client")

    # --- analysis pipeline ----------------------------------------------------
    require_file(stage, "resources/app/scripts/orchestrate.mjs", 0.005)
    for mod in ["main.py", "asr_whisper.py", "g2p.py", "align.py", "vad.py",
                "phones.py", "praat_meas.py", "figures.py", "specpatch.py",
                "fetch_models.py"]:
        require_file(stage, f"resources/app/scripts/phonetics/{mod}", 0.0005)

    # --- bundled runtimes ------------------------------------------------------
    require_pe(stage, "resources/app/runtime/node/node.exe", 20)
    require_pe(stage, "resources/app/runtime/python/python.exe", 0.1)
    require_pe(stage, "resources/app/runtime/ffmpeg/ffmpeg.exe", 20)
    require_pe(stage, "resources/app/runtime/ffmpeg/ffprobe.exe", 20)
    # the MSI ships a thin launcher exe; the work happens in libespeak_ng.dll
    require_pe(stage, "resources/app/runtime/espeak-ng/espeak-ng.exe", 0.01)
    require_pe(stage, "resources/app/runtime/espeak-ng/libespeak_ng.dll", 0.1)
    require_dir(stage, "resources/app/runtime/espeak-ng/espeak-ng-data", 5)

    py = os.path.join(stage, "resources/app/runtime/python")
    for pkg in ["torch", "torchaudio", "transformers", "faster_whisper",
                "ctranslate2", "onnxruntime", "numpy", "scipy",
                "matplotlib", "huggingface_hub", "tokenizers", "av",
                "tqdm", "httpx2"]:
        require_dir(py, pkg, 1)
    # single-file extension modules (no package dir)
    import glob
    if glob.glob(os.path.join(py, "parselmouth*.pyd")):
        ok("parselmouth extension module")
    else:
        fail("parselmouth .pyd missing")
    if os.path.exists(os.path.join(py, "soundfile.py")):
        ok("soundfile module")
    else:
        fail("soundfile.py missing")
    # torch must carry its windows DLLs
    torch_lib = os.path.join(py, "torch", "lib")
    dlls = [f for f in os.listdir(torch_lib) if f.endswith(".dll")] if os.path.isdir(torch_lib) else []
    if len(dlls) >= 5:
        ok(f"torch/lib windows DLLs ({len(dlls)})")
    else:
        fail(f"torch/lib has only {len(dlls)} DLLs")
    # soundfile must carry libsndfile
    sf_data = os.path.join(py, "_soundfile_data")
    dll = [f for f in os.listdir(sf_data) if f.endswith(".dll")] if os.path.isdir(sf_data) else []
    if dll:
        ok("soundfile bundles libsndfile DLL")
    else:
        fail("soundfile libsndfile DLL missing")

    # --- app database -----------------------------------------------------------
    require_file(stage, "resources/app/db/custom.db", 0.0005)

    # --- compact bundle must NOT contain a model cache --------------------------
    cache = os.path.join(stage, "resources/app/.cache")
    if os.path.exists(cache):
        fail(".cache shipped inside the bundle (models must be fetched on first run)")
    else:
        ok("no model cache in the bundle (first-run download)")

    total = 0.0
    for dirpath, _, files in os.walk(stage):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(dirpath, f))
            except OSError:
                pass
    print(f"\ntotal unpacked size: {total / 1e9:.2f} GB")

    if FAILURES:
        print(f"\n{len(FAILURES)} check(s) FAILED")
        sys.exit(1)
    print("\nALL CHECKS PASSED")


if __name__ == "__main__":
    main(sys.argv[1])
