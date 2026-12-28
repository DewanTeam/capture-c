#!/usr/bin/env python3
"""Refresh the published BushSMP resource pack with the latest NoteBlockAPI instruments and logo."""
from __future__ import annotations

import argparse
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


def merge_json(base_path: Path, incoming_path: Path) -> None:
    base = json.loads(base_path.read_text(encoding="utf-8"))
    incoming = json.loads(incoming_path.read_text(encoding="utf-8"))

    def merge(target: dict, source: dict) -> None:
        for key, value in source.items():
            if key not in target:
                target[key] = value
            elif isinstance(target[key], dict) and isinstance(value, dict):
                merge(target[key], value)
            # Conflicting leaf definitions preserve the existing BushSMP pack.
    merge(base, incoming)
    base_path.write_text(json.dumps(base, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def copy_instrument_assets(source: Path, destination: Path) -> tuple[int, int]:
    copied = conflicts = 0
    for item in source.rglob("*"):
        if not item.is_file():
            continue
        relative = item.relative_to(source)
        if relative.as_posix() in {"pack.mcmeta", "pack.png"}:
            continue
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            if relative.name == "sounds.json":
                merge_json(target, item)
                copied += 1
            else:
                conflicts += 1
            continue
        shutil.copy2(item, target)
        copied += 1
    return copied, conflicts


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
    parser.add_argument("--website-license", type=Path, required=True)
    parser.add_argument("--noteblock-license", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("dist/bushsmp.zip"))
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="bushsmp-pack-") as temporary:
        temp = Path(temporary)
        base_unpacked = temp / "base"
        instruments_unpacked = temp / "instruments"
        safe_extract(args.base, base_unpacked)
        safe_extract(args.instruments, instruments_unpacked)
        base_root = find_base_root(base_unpacked)
        instruments_root = find_assets_root(instruments_unpacked)

        pack_root = temp / "merged"
        shutil.copytree(base_root, pack_root)
        copied, conflicts = copy_instrument_assets(instruments_root, pack_root)
        make_pack_icon(args.logo, pack_root / "pack.png")

        licenses = pack_root / "THIRD-PARTY-LICENSES"
        licenses.mkdir(exist_ok=True)
        shutil.copy2(args.website_license, licenses / "BushSMP-Website-GPL-3.0.txt")
        shutil.copy2(args.noteblock_license, licenses / "NoteBlockAPI-LGPL-3.0.txt")
        (pack_root / "THIRD-PARTY-CREDITS.txt").write_text(
            "BushSMP resource pack\n\n"
            "BushSMP logo: https://github.com/ganeshbistakaji/BushSMP-Website\n"
            "  Project licence: GPL-3.0 (see THIRD-PARTY-LICENSES/BushSMP-Website-GPL-3.0.txt)\n\n"
            "NoteBlockAPI Instruments assets: https://github.com/koca2000/NoteBlockAPI\n"
            "  Project licence: LGPL-3.0 (see THIRD-PARTY-LICENSES/NoteBlockAPI-LGPL-3.0.txt)\n\n"
            "Existing BushSMP pack files are preferred on conflicts; sounds.json is merged by key.\n",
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
        forbidden = [
            name for name in names
            if name.casefold().startswith("assets/lunareclipse.watching/")
            or "from-the-fog" in name.casefold()
            or "_ftf." in name.casefold()
        ]
        if forbidden:
            preview = ", ".join(sorted(forbidden)[:10])
            raise RuntimeError(f"From The Fog assets are still present in the final pack: {preview}")

    digest = hashlib.sha1(args.output.read_bytes()).hexdigest()
    args.output.with_suffix(".sha1").write_text(digest + "\n", encoding="ascii")
    print(f"Created {args.output} ({args.output.stat().st_size} bytes)")
    print("pack.png: 256x256")
    print(f"Instrument files merged: {copied}; preserved base-pack conflicts: {conflicts}")
    print(f"SHA1: {digest}")


if __name__ == "__main__":
    main()
