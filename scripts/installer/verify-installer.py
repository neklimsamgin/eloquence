#!/usr/bin/env python3
"""Sanity-check the produced Eloquence setup executable (PE header, size)."""
import hashlib
import os
import struct
import sys


def main(path: str) -> None:
    size = os.path.getsize(path)
    assert size > 10_000_000, f"installer suspiciously small: {size} bytes"

    with open(path, "rb") as f:
        head = f.read(0x400)
        assert head[:2] == b"MZ", "missing MZ header (not a PE)"
        pe_off = struct.unpack_from("<I", head, 0x3C)[0]
        assert 0 < pe_off < size, f"implausible PE offset {pe_off}"
        f.seek(pe_off)
        assert f.read(4) == b"PE\x00\x00", "missing PE signature"

    sha = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            sha.update(chunk)

    print(f"installer OK: {path}")
    print(f"  size:   {size / 1e6:.1f} MB")
    print(f"  sha256: {sha.hexdigest()}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: verify-installer.py <setup.exe>")
    main(sys.argv[1])
