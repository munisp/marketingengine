#!/usr/bin/env python3
"""Recover and verify the Marketing Engine ed30e70 source tree."""
from pathlib import Path
import base64
import hashlib
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "recovered-ed30e70"
BASE_SHA256 = "d0eb4b555aa059ab92aa9498d9fc6b6350c7e016c99a6dc79f633f6feed63277"
FORWARD_SHA256 = "c2f61af30ce3fe277528f05a4ae78d7394f869bc051d0197e8bab840be576ee4"
EXPECTED_TREE = "b41fccc4e068731c5cb4ee96f0c105a50cb0442d"


def compact(path: Path) -> str:
    return "".join(path.read_text().split())


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run(*args: str, cwd: Path) -> str:
    result = subprocess.run(args, cwd=cwd, check=True, text=True, capture_output=True)
    return result.stdout.strip()


if OUT.exists():
    raise SystemExit(f"Refusing to overwrite existing recovery directory: {OUT}")

base_chunks = sorted((ROOT / ".bootstrap" / "chunks").glob("chunk-*"))
if len(base_chunks) != 24:
    raise SystemExit(f"Expected 24 base chunks, found {len(base_chunks)}")

base_text = []
for path in base_chunks:
    if path.name == "chunk-011":
        lines = path.read_text().splitlines()
        if len(lines[6]) == 999:
            lines[6] = lines[6][:851] + "V" + lines[6][851:]
        if len(lines[6]) != 1000 or lines[6][851] != "V":
            raise SystemExit("chunk-011 does not match the verified damaged or repaired form")
        base_text.append("".join(lines))
    else:
        base_text.append(compact(path))

base_xz = base64.b64decode("".join(base_text), validate=True)
if sha256(base_xz) != BASE_SHA256:
    raise SystemExit("Repaired base archive checksum mismatch")

forward_parts = sorted((ROOT / ".bootstrap" / "forward-ed30e70").glob("part-*"))
if len(forward_parts) != 22:
    raise SystemExit(f"Expected 22 forward parts, found {len(forward_parts)}")
forward_xz = base64.b64decode("".join(compact(path) for path in forward_parts), validate=True)
if sha256(forward_xz) != FORWARD_SHA256:
    raise SystemExit("Forward patch checksum mismatch")

import lzma
forward_patch = lzma.decompress(forward_xz, format=lzma.FORMAT_XZ)
base_archive = ROOT / ".recovered-base.tar.xz"
forward_file = ROOT / ".recovered-forward.patch"
base_archive.write_bytes(base_xz)
forward_file.write_bytes(forward_patch)
try:
    OUT.mkdir()
    with tarfile.open(base_archive, "r:xz") as archive:
        archive.extractall(OUT, filter="tar")
    run("git", "init", "--quiet", cwd=OUT)
    run("git", "apply", str(forward_file), cwd=OUT)
    run("git", "add", "-A", cwd=OUT)
    actual_tree = run("git", "write-tree", cwd=OUT)
    if actual_tree != EXPECTED_TREE:
        raise SystemExit(f"Restored tree mismatch: {actual_tree}")
finally:
    base_archive.unlink(missing_ok=True)
    forward_file.unlink(missing_ok=True)

print(f"Verified Marketing Engine source recovered to: {OUT}")
print(f"Tree: {EXPECTED_TREE}")
