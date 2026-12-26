#!/usr/bin/env python3
"""Refresh BushSMP with its logo, NoteBlockAPI instruments, and From The Fog assets only."""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import shutil
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

from PIL import Image, ImageOps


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


def find_base_root(extracted: Path) -> Path:
    candidates = [item.parent for item in extracted.rglob("pack.mcmeta") if item.is_file()]
    if not candidates:
        raise RuntimeError("The existing BushSMP logo pack does not contain pack.mcmeta")
    return min(candidates, key=lambda item: len(item.parts))


def find_assets_root(extracted: Path) -> Path:
    candidates = [item for item in [extracted, *extracted.rglob("*")] if item.is_dir() and (item / "assets").is_dir()]
    with_metadata = [item for item in candidates if (item / "pack.mcmeta").is_file()]
    if with_metadata:
        return min(with_metadata, key=lambda item: len(item.parts))
    if candidates:
        return min(candidates, key=lambda item: len(item.parts))
    raise RuntimeError("NoteBlockAPI Instruments.zip did not contain an assets/ directory")


def merge_json(base_path: Path, incoming_path: Path) -> bool:
    """Merge missing JSON keys and append unique array entries; BushSMP wins leaf conflicts."""
    base = json.loads(base_path.read_text(encoding="utf-8"))
    incoming = json.loads(incoming_path.read_text(encoding="utf-8"))
    if not isinstance(base, dict) or not isinstance(incoming, dict):
        raise ValueError("Only JSON object files can be merged safely")

    def merge(target: dict, source: dict) -> bool:
        changed = False
        for key, value in source.items():
            if key not in target:
                target[key] = copy.deepcopy(value)
                changed = True
            elif isinstance(target[key], dict) and isinstance(value, dict):
                changed = merge(target[key], value) or changed
            elif isinstance(target[key], list) and isinstance(value, list):
                for entry in value:
                    if entry not in target[key]:
                        target[key].append(copy.deepcopy(entry))
                        changed = True
            # Conflicting scalar values preserve the existing BushSMP definition.
        return changed

    changed = merge(base, incoming)
    if changed:
        base_path.write_text(json.dumps(base, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return changed


def copy_assets(source_assets: Path, destination_assets: Path) -> tuple[int, int, int]:
    """Copy one pack's assets/ tree without copying its pack metadata, icon, or data/ tree."""
    if not source_assets.is_dir():
        raise RuntimeError(f"Resource pack is missing assets/: {source_assets}")
    copied = merged = conflicts = 0
    for item in source_assets.rglob("*"):
        if not item.is_file():
            continue
        relative = item.relative_to(source_assets)
        target = destination_assets / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            if relative.suffix.lower() == ".json":
                try:
                    changed = merge_json(target, item)
                except (OSError, UnicodeError, json.JSONDecodeError, ValueError):
                    conflicts += 1
                else:
                    if changed:
                        merged += 1
                    else:
                        conflicts += 1
            else:
                conflicts += 1
            continue
        shutil.copy2(item, target)
        copied += 1
    return copied, merged, conflicts


def make_pack_icon(logo: Path, output: Path) -> None:
    with Image.open(logo) as original:
        image = original.convert("RGBA")
        fitted = ImageOps.contain(image, (256, 256), method=Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
        canvas.alpha_composite(fitted, ((256 - fitted.width) // 2, (256 - fitted.height) // 2))
        canvas.save(output, format="PNG", optimize=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--logo", type=Path, required=True)
    parser.add_argument("--instruments", type=Path, required=True)
    parser.add_argument("--from-the-fog", type=Path, required=True)
    parser.add_argument("--from-the-fog-license", type=Path, required=True)
    parser.add_argument("--website-license", type=Path, required=True)
    parser.add_argument("--noteblock-license", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("dist/bushsmp.zip"))
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="bushsmp-pack-") as temporary:
        temp = Path(temporary)
        base_unpacked = temp / "base"
        instruments_unpacked = temp / "instruments"
        from_the_fog_unpacked = temp / "from-the-fog"
        safe_extract(args.base, base_unpacked)
        safe_extract(args.instruments, instruments_unpacked)
        safe_extract(args.from_the_fog, from_the_fog_unpacked)
        base_root = find_base_root(base_unpacked)
        instruments_root = find_assets_root(instruments_unpacked)
        from_the_fog_root = find_assets_root(from_the_fog_unpacked)

        pack_root = temp / "merged"
        shutil.copytree(base_root, pack_root)
        instrument_copied, instrument_merged, instrument_conflicts = copy_assets(
            instruments_root / "assets", pack_root / "assets"
        )
        ftf_copied, ftf_merged, ftf_conflicts = copy_assets(
            from_the_fog_root / "assets", pack_root / "assets"
        )
        if not (pack_root / "assets" / "lunareclipse.watching").is_dir():
            raise RuntimeError("From The Fog assets were not merged: assets/lunareclipse.watching is missing")
        make_pack_icon(args.logo, pack_root / "pack.png")

        licenses = pack_root / "THIRD-PARTY-LICENSES"
        licenses.mkdir(exist_ok=True)
        shutil.copy2(args.website_license, licenses / "BushSMP-Website-GPL-3.0.txt")
        shutil.copy2(args.noteblock_license, licenses / "NoteBlockAPI-LGPL-3.0.txt")
        shutil.copy2(args.from_the_fog_license, licenses / "From-The-Fog-CC-BY-NC-SA-4.0.txt")
        (pack_root / "THIRD-PARTY-CREDITS.txt").write_text(
            "BushSMP resource pack\n\n"
            "BushSMP logo: https://github.com/ganeshbistakaji/BushSMP-Website\n"
            "  Project licence: GPL-3.0 (see THIRD-PARTY-LICENSES/BushSMP-Website-GPL-3.0.txt)\n\n"
            "NoteBlockAPI Instruments assets: https://github.com/koca2000/NoteBlockAPI\n"
            "  Project licence: LGPL-3.0 (see THIRD-PARTY-LICENSES/NoteBlockAPI-LGPL-3.0.txt)\n\n"
            "From The Fog v1.11.4-26.4 resource assets: https://github.com/LunarEclipseStudios/From-The-Fog/releases/tag/v1.11.4-26.4\n"
            "  Original project: Lunar Eclipse Studios and contributors.\n"
            "  Project licence: CC BY-NC-SA 4.0 (see THIRD-PARTY-LICENSES/From-The-Fog-CC-BY-NC-SA-4.0.txt)\n"
            "  Only the source pack's assets/ directory is included; its data/ datapack files are not copied.\n\n"
            "Existing BushSMP files are preferred on conflicts; JSON objects and unique array entries are merged.\n",
            encoding="utf-8",
        )

        metadata = pack_root / "pack.mcmeta"
        if not metadata.is_file():
            raise RuntimeError("Merged pack is missing pack.mcmeta")
        pack_data = json.loads(metadata.read_text(encoding="utf-8"))
        if not isinstance(pack_data, dict) or "pack" not in pack_data:
            raise RuntimeError("pack.mcmeta is not a valid Java resource-pack metadata object")
        with Image.open(pack_root / "pack.png") as icon:
            if icon.size != (256, 256):
                raise RuntimeError(f"pack.png must be 256x256, found {icon.size}")

        args.output.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(args.output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zipped:
            for item in sorted(pack_root.rglob("*")):
                if item.is_file():
                    zipped.write(item, item.relative_to(pack_root).as_posix())

    with zipfile.ZipFile(args.output) as zipped:
        bad = zipped.testzip()
        if bad:
            raise RuntimeError(f"ZIP integrity check failed at {bad}")
        names = set(zipped.namelist())
        if "pack.mcmeta" not in names or "pack.png" not in names or not any(name.startswith("assets/") for name in names):
            raise RuntimeError("Final ZIP is missing pack metadata, icon, or assets")

    digest = hashlib.sha1(args.output.read_bytes()).hexdigest()
    args.output.with_suffix(".sha1").write_text(digest + "\n", encoding="ascii")
    print(f"Created {args.output} ({args.output.stat().st_size} bytes)")
    print("pack.png: 256x256")
    print(
        "NoteBlockAPI assets: "
        f"copied {instrument_copied}; merged JSON {instrument_merged}; "
        f"preserved conflicts {instrument_conflicts}"
    )
    print(
        "From The Fog assets only: "
        f"copied {ftf_copied}; merged JSON {ftf_merged}; "
        f"preserved conflicts {ftf_conflicts}"
    )
    print("From The Fog data/ directory: intentionally excluded")
    print(f"SHA1: {digest}")


if __name__ == "__main__":
    main()
