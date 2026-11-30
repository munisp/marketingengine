# Marketing Engine source recovery: ed30e70

> **UPLOAD INCOMPLETE — DO NOT USE AS A COMPLETE BACKUP.** Only forward parts `part-00` and `part-01` are currently present. Parts `part-02` through `part-21` are not yet uploaded, so the recovery script cannot succeed yet. The complete verified Git bundle remains in local/platform recovery storage. This notice must be removed only after all 22 parts are fetched back and the remote recovery script passes end to end.

This branch is intended as a **source-recovery backup**, not an exact push of the local Git commit history. The unrelated remote `main` history is preserved.

Verified local source commit: `ed30e706d7cef8e882019148de0ab73c7fdee5cb`  
Verified local tree: `b41fccc4e068731c5cb4ee96f0c105a50cb0442d`

The completed backup is designed to contain:

1. The original Base64/XZ source archive under `.bootstrap/chunks/`, based on ancestor commit `11a2d27b2cfd4b52d0ab4a97ea947cb77d344064`.
2. A deterministic repair for the single missing Base64 character in `chunk-011` (line 7, column 852: insert `V`).
3. A Base64/XZ binary Git patch under `.bootstrap/forward-ed30e70/`, advancing that ancestor tree to the verified `ed30e70` tree.
4. `recover-ed30e70.py`, which performs all decoding, repair, checksum, patch, and final tree checks.

Expected checksums:

- Repaired base XZ: `d0eb4b555aa059ab92aa9498d9fc6b6350c7e016c99a6dc79f633f6feed63277`
- Forward patch XZ: `c2f61af30ce3fe277528f05a4ae78d7394f869bc051d0197e8bab840be576ee4`
- Restored Git tree: `b41fccc4e068731c5cb4ee96f0c105a50cb0442d`

After the upload is complete and this notice has been removed, run from this branch's root:

```bash
python3 recover-ed30e70.py
```

The script creates `recovered-ed30e70/` and stops unless every checksum and the final Git tree match. No credentials or provider configuration are included in the recovery process.
