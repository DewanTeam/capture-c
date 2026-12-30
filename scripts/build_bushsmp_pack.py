#!/usr/bin/env python3
"""Remove the retired From The Fog assets from the published BushSMP resource pack."""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import struct
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

FTF_ONLY_PATHS = {
    "assets/minecraft/atlases/blocks.json",
    "assets/minecraft/shaders/core/item.fsh",
    "assets/minecraft/shaders/core/item_old.fsh",
    "assets/minecraft/sounds/entity/armorstand/break1.ogg",
    "assets/minecraft/sounds/entity/armorstand/break2.ogg",
    "assets/minecraft/sounds/entity/armorstand/break3.ogg",
    "assets/minecraft/sounds/entity/armorstand/break4.ogg",
    "assets/minecraft/textures/gui/title/background/panorama_3.png",
    "assets/minecraft/textures/particle/glint.png",
}
PRESERVED_BUSH_SMP_LOGO = "assets/bushsmp/textures/font/logo.png"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def has_ftf_assets(names: set[str]) -> bool:
    return any(
        name.casefold().startswith("assets/lunareclipse.watching/")
        or "from-the-fog" in name.casefold()
        or "_ftf." in name.casefold()
        or name in FTF_ONLY_PATHS
        for name in names
    )


def safe_extract(archive: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zipped:
        for info in zipped.infolist():
            normalized = PurePosixPath(info.filename)
            if normalized.is_absolute() or ".." in normalized.parts:
                raise RuntimeError(f"Unsafe path in {archive.name}: {info.filename}")
            target = destination.joinpath(*normalized.parts)
            if info.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zipped.open(info) as source, target.open("wb") as output:
                shutil.copyfileobj(source, output)


def read_pack_entries(archive: Path) -> set[str]:
    with zipfile.ZipFile(archive) as zipped:
        bad = zipped.testzip()
        if bad:
            raise RuntimeError(f"Input ZIP integrity check failed at {bad}")
        return {name for name in zipped.namelist() if not name.endswith("/")}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--current", type=Path, required=True)
    parser.add_argument("--clean-baseline", type=Path)
    parser.add_argument("--output", type=Path, default=Path("dist/bushsmp.zip"))
    args = parser.parse_args()

    current_names = read_pack_entries(args.current)
    if "pack.mcmeta" not in current_names or "pack.png" not in current_names:
        raise RuntimeError("Current release ZIP is missing pack.mcmeta or pack.png")

    contaminated = has_ftf_assets(current_names)
    if contaminated:
        if args.clean_baseline is None or not args.clean_baseline.is_file():
            raise RuntimeError(
                "The current release contains From The Fog resources, but the verified clean baseline is unavailable."
            )
        base_archive = args.clean_baseline
        baseline_names = read_pack_entries(base_archive)
        if has_ftf_assets(baseline_names):
            raise RuntimeError("The archived baseline is not clean; refusing to publish it.")
        print(f"Detected From The Fog resources in current pack ({len(current_names)} files).")
        print(f"Using verified clean baseline: {base_archive}")
    else:
        base_archive = args.current
        baseline_names = current_names
        print("Current release is already free of From The Fog resources.")

    with tempfile.TemporaryDirectory(prefix="bushsmp-clean-pack-") as temporary:
        pack_root = Path(temporary) / "pack"
        safe_extract(base_archive, pack_root)

        # Keep the newer BushSMP logo image from the current release; it is not FTF content.
        if contaminated:
            with zipfile.ZipFile(args.current) as current_zip:
                if PRESERVED_BUSH_SMP_LOGO in current_zip.namelist():
                    logo = pack_root / PRESERVED_BUSH_SMP_LOGO
                    logo.parent.mkdir(parents=True, exist_ok=True)
                    logo.write_bytes(current_zip.read(PRESERVED_BUSH_SMP_LOGO))

        metadata_path = pack_root / "pack.mcmeta"
        try:
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError) as error:
            raise RuntimeError(f"Invalid pack.mcmeta: {error}") from error
        if not isinstance(metadata, dict) or not isinstance(metadata.get("pack"), dict):
            raise RuntimeError("pack.mcmeta is not a valid Java resource-pack metadata object")

        icon_header = (pack_root / "pack.png").read_bytes()[:24]
        if len(icon_header) < 24 or icon_header[:8] != PNG_SIGNATURE:
            raise RuntimeError("pack.png is not a valid PNG image")
        icon_width, icon_height = struct.unpack(">II", icon_header[16:24])
        if (icon_width, icon_height) != (256, 256):
            raise RuntimeError(f"pack.png must be 256x256, found {icon_width}x{icon_height}")

        args.output.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(
            args.output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9
        ) as zipped:
            for item in sorted(pack_root.rglob("*")):
                if item.is_file():
                    zipped.write(item, item.relative_to(pack_root).as_posix())

    final_names = read_pack_entries(args.output)
    if "pack.mcmeta" not in final_names or "pack.png" not in final_names:
        raise RuntimeError("Final ZIP is missing pack metadata or icon")
    if not any(name.startswith("assets/") for name in final_names):
        raise RuntimeError("Final ZIP is missing assets/")
    if any(name.startswith("data/") for name in final_names):
        raise RuntimeError("Final ZIP unexpectedly contains datapack data/")
    remaining = sorted(name for name in final_names if has_ftf_assets({name}))
    if remaining:
        raise RuntimeError("From The Fog resources remain in the final ZIP: " + ", ".join(remaining[:10]))

    credits = pack_root / "THIRD-PARTY-CREDITS.txt"
    if credits.is_file() and "from the fog" in credits.read_text(encoding="utf-8").casefold():
        raise RuntimeError("From The Fog attribution remains in THIRD-PARTY-CREDITS.txt")

    digest = hashlib.sha1(args.output.read_bytes()).hexdigest()
    args.output.with_suffix(".sha1").write_text(digest + "\n", encoding="ascii")
    print(f"Created {args.output} ({args.output.stat().st_size} bytes)")
    print(f"Files in source pack: {len(current_names)}")
    print(f"Files in final pack: {len(final_names)}")
    print(f"Files removed: {len(current_names) - len(final_names)}")
    print("Preserved BushSMP logo: " + PRESERVED_BUSH_SMP_LOGO)
    print("From The Fog resource files: 0")
    print("Datapack data/ files: 0")
    print(f"SHA1: {digest}")


if __name__ == "__main__":
    main()
