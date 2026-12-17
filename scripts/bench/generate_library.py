#!/usr/bin/env python3
"""Fabrique une bibliothèque d'essai réaliste pour chronométrer MetaMap.

Exemple : python3 scripts/bench/generate_library.py /tmp/Photos-essai --count 10000

Quelques dizaines de modèles en vraie taille sont créés avec ffmpeg et sips (photos iPhone
12 Mpx en HEIC et en JPEG, photos d'appareil 24 Mpx, vidéos 1080p et 4K, captures d'écran,
images WhatsApp). Chaque fichier de la bibliothèque est ensuite une copie du modèle
(clonefile : sur APFS, la copie ne prend presque pas de place), dont on réécrit sur place
la date, le lieu et la date de modification. Le tirage est déterministe (--seed).

Ne pas placer la bibliothèque dans un dossier sauvegardé ou synchronisé : la sauvegarde
recopierait la taille réelle de chaque fichier (environ 30 Go pour 10 000 fichiers).
"""

from __future__ import annotations

import argparse
import ctypes
import datetime as dt
import json
import math
import os
import random
import shutil
import struct
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path

# ---------------------------------------------------------------------------
# Lieux et appareils
# ---------------------------------------------------------------------------

HOME = ("Paris", 48.8566, 2.3522, 0.08)
TRIPS = [
    ("Bretagne", 48.6493, -2.0257, 0.25),
    ("Lyon", 45.7640, 4.8357, 0.05),
    ("Marseille", 43.2965, 5.3698, 0.06),
    ("Annecy", 45.8992, 6.1294, 0.05),
    ("Biarritz", 43.4832, -1.5586, 0.04),
    ("Chamonix", 45.9237, 6.8694, 0.05),
    ("Rome", 41.9028, 12.4964, 0.05),
    ("Barcelone", 41.3874, 2.1686, 0.05),
    ("Lisbonne", 38.7223, -9.1393, 0.05),
    ("Londres", 51.5072, -0.1276, 0.06),
    ("Amsterdam", 52.3676, 4.9041, 0.04),
    ("Berlin", 52.5200, 13.4050, 0.06),
    ("New York", 40.7128, -74.0060, 0.06),
    ("Tokyo", 35.6762, 139.6503, 0.08),
    ("Marrakech", 31.6295, -7.9811, 0.05),
    ("Montréal", 45.5019, -73.5674, 0.05),
    ("Corse", 41.9192, 8.7386, 0.30),
    ("Provence", 43.9493, 4.8055, 0.20),
]
EVENT_NAMES = ["Week-end", "Vacances", "Anniversaire", "Balade", "Concert", "Mariage", "Noël", "Rando", "Visite", "Soirée"]

PHONES = [("Apple", "iPhone 8"), ("Apple", "iPhone 11"), ("Apple", "iPhone 13 Pro"), ("Apple", "iPhone 15 Pro")]
CAMERAS = [("Canon", "Canon EOS R6"), ("NIKON CORPORATION", "NIKON Z 6"), ("SONY", "ILCE-7M3")]


@dataclass
class Template:
    path: Path
    kind: str  # heic, jpeg, camera, png, whatsapp, mov, mov4k, mp4
    gps: bool
    marks: dict[str, int] = field(default_factory=dict)
    big_endian: bool = False


# ---------------------------------------------------------------------------
# EXIF (TIFF) écrit à la main, pour connaître la place de chaque valeur
# ---------------------------------------------------------------------------

ASCII, SHORT, LONG, RATIONAL, BYTE, UNDEFINED = 2, 3, 4, 5, 1, 7
PLACEHOLDER_DATE = b"2000:01:01 00:00:00\x00"
PLACEHOLDER_OFFSET = b"+00:00\x00"


def ascii_value(text: str | bytes) -> bytes:
    data = text if isinstance(text, bytes) else text.encode()
    return data if data.endswith(b"\x00") else data + b"\x00"


def rationals(*pairs: tuple[int, int]) -> bytes:
    return b"".join(struct.pack("<II", n, d) for n, d in pairs)


def build_ifd(entries, start: int, next_ifd: int, marks: dict[str, int]) -> bytes:
    """entries : (tag, type, count, valeur brute, repère ou None)."""
    entries = sorted(entries, key=lambda entry: entry[0])
    data_start = start + 2 + 12 * len(entries) + 4
    body, data = b"", b""
    for index, (tag, kind, count, payload, mark) in enumerate(entries):
        if len(payload) <= 4:
            body += struct.pack("<HHI", tag, kind, count) + payload.ljust(4, b"\x00")
            if mark:
                marks[mark] = start + 2 + 12 * index + 8
        else:
            offset = data_start + len(data)
            body += struct.pack("<HHII", tag, kind, count, offset)
            if mark:
                marks[mark] = offset
            data += payload
            if len(data) % 2:
                data += b"\x00"
    return struct.pack("<H", len(entries)) + body + struct.pack("<I", next_ifd) + data


def ifd_size(entries) -> int:
    return len(build_ifd(entries, 0, 0, {}))


def build_exif(make: str, model: str, width: int, height: int, orientation: int, gps: bool, thumbnail: bytes | None) -> tuple[bytes, dict[str, int]]:
    """Renvoie le segment TIFF et la position (depuis le début du TIFF) des valeurs à réécrire."""
    software = "17.5.1" if make == "Apple" else "Ver.1.00"
    ifd0 = [
        (0x010F, ASCII, len(make) + 1, ascii_value(make), None),
        (0x0110, ASCII, len(model) + 1, ascii_value(model), None),
        (0x0112, SHORT, 1, struct.pack("<H", orientation), None),
        (0x011A, RATIONAL, 1, rationals((72, 1)), None),
        (0x011B, RATIONAL, 1, rationals((72, 1)), None),
        (0x0128, SHORT, 1, struct.pack("<H", 2), None),
        (0x0131, ASCII, len(software) + 1, ascii_value(software), None),
        (0x0132, ASCII, 20, PLACEHOLDER_DATE, "date0"),
        (0x8769, LONG, 1, struct.pack("<I", 0), None),
    ]
    if gps:
        ifd0.append((0x8825, LONG, 1, struct.pack("<I", 0), None))
    lens = f"{model} back camera 6.86mm f/1.78" if make == "Apple" else "24-105mm F4"
    exif = [
        (0x829A, RATIONAL, 1, rationals((1, 120)), None),
        (0x829D, RATIONAL, 1, rationals((178, 100)), None),
        (0x8827, SHORT, 1, struct.pack("<H", 64), None),
        (0x9000, UNDEFINED, 4, b"0232", None),
        (0x9003, ASCII, 20, PLACEHOLDER_DATE, "date1"),
        (0x9004, ASCII, 20, PLACEHOLDER_DATE, "date2"),
        (0x9011, ASCII, 7, PLACEHOLDER_OFFSET, "offset"),
        (0x920A, RATIONAL, 1, rationals((686, 100)), None),
        (0xA002, LONG, 1, struct.pack("<I", width), None),
        (0xA003, LONG, 1, struct.pack("<I", height), None),
        (0xA434, ASCII, len(lens) + 1, ascii_value(lens), None),
    ]
    gps_ifd = [
        (0x0000, BYTE, 4, bytes([2, 2, 0, 0]), None),
        (0x0001, ASCII, 2, b"N\x00", "latref"),
        (0x0002, RATIONAL, 3, rationals((0, 1), (0, 1), (0, 100)), "lat"),
        (0x0003, ASCII, 2, b"E\x00", "lonref"),
        (0x0004, RATIONAL, 3, rationals((0, 1), (0, 1), (0, 100)), "lon"),
        (0x0005, BYTE, 1, b"\x00", None),
        (0x0006, RATIONAL, 1, rationals((3500, 100)), None),
    ]
    ifd1 = [
        (0x0103, SHORT, 1, struct.pack("<H", 6), None),
        (0x0201, LONG, 1, struct.pack("<I", 0), None),
        (0x0202, LONG, 1, struct.pack("<I", len(thumbnail or b"")), None),
    ]

    exif_start = 8 + ifd_size(ifd0)
    gps_start = exif_start + ifd_size(exif)
    ifd1_start = gps_start + (ifd_size(gps_ifd) if gps else 0)
    thumb_start = ifd1_start + ifd_size(ifd1)

    ifd0 = [(t, k, c, struct.pack("<I", exif_start) if t == 0x8769 else struct.pack("<I", gps_start) if t == 0x8825 else p, m) for t, k, c, p, m in ifd0]
    ifd1 = [(t, k, c, struct.pack("<I", thumb_start) if t == 0x0201 else p, m) for t, k, c, p, m in ifd1]

    marks: dict[str, int] = {}
    tiff = b"II*\x00" + struct.pack("<I", 8)
    tiff += build_ifd(ifd0, 8, ifd1_start if thumbnail else 0, marks)
    tiff += build_ifd(exif, exif_start, 0, marks)
    if gps:
        tiff += build_ifd(gps_ifd, gps_start, 0, marks)
    if thumbnail:
        tiff += build_ifd(ifd1, ifd1_start, 0, marks)
        tiff += thumbnail
    return tiff, marks


def find_tiff_marks(data: bytes) -> tuple[int, bool, dict[str, int]]:
    """Retrouve dans un fichier (JPEG, HEIC) la position des dates et des coordonnées EXIF."""
    # Dans un HEIC, « Exif » apparaît aussi comme type d'élément : on cherche l'en-tête TIFF qui suit.
    start = -1
    for header in (b"Exif\x00\x00II*\x00", b"Exif\x00\x00MM\x00*"):
        found = data.find(header)
        if found >= 0 and (start < 0 or found < start):
            start = found
    if start < 0:
        raise ValueError("EXIF introuvable")
    base = start + 6
    big = data[base : base + 2] == b"MM"
    order = ">" if big else "<"
    u16 = lambda at: struct.unpack_from(order + "H", data, at)[0]  # noqa: E731
    u32 = lambda at: struct.unpack_from(order + "I", data, at)[0]  # noqa: E731
    marks: dict[str, int] = {}

    def walk(offset: int, wanted: dict[int, str]) -> dict[int, int]:
        pointers: dict[int, int] = {}
        count = u16(base + offset)
        for index in range(count):
            entry = base + offset + 2 + 12 * index
            tag, kind, n = u16(entry), u16(entry + 2), u32(entry + 4)
            size = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 10: 8}.get(kind, 1) * n
            value_at = entry + 8 if size <= 4 else base + u32(entry + 8)
            if tag in wanted:
                marks[wanted[tag]] = value_at - base
            if tag in (0x8769, 0x8825):
                pointers[tag] = u32(entry + 8)
        return pointers

    pointers = walk(u32(base + 4), {0x0132: "date0"})
    if 0x8769 in pointers:
        walk(pointers[0x8769], {0x9003: "date1", 0x9004: "date2", 0x9011: "offset"})
    if 0x8825 in pointers:
        walk(pointers[0x8825], {0x0001: "latref", 0x0002: "lat", 0x0003: "lonref", 0x0004: "lon"})
    return base, big, marks


# ---------------------------------------------------------------------------
# Modèles
# ---------------------------------------------------------------------------


def run(*command: str) -> None:
    subprocess.run(command, check=True, capture_output=True)


def ffmpeg_image(path: Path, width: int, height: int, seed: int, grain: str, quality: int) -> None:
    rng = random.Random(seed)
    colors = ":".join(f"c{i}=0x{rng.randrange(0x1000000):06x}" for i in range(4))
    source = f"gradients=s={grain}:{colors}:n=4:seed={seed},noise=alls=14:allf=u,scale={width}:{height}:flags=bicubic"
    run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, "-frames:v", "1", "-q:v", str(quality), str(path))


def with_exif(jpeg: Path, tiff: bytes) -> None:
    data = jpeg.read_bytes()
    assert data[:2] == b"\xff\xd8"
    rest = data[2:]
    if rest[:2] == b"\xff\xe0":  # on retire l'en-tête JFIF, absent des photos d'appareil
        rest = rest[2 + struct.unpack(">H", rest[2:4])[0] :]
    segment = b"Exif\x00\x00" + tiff
    jpeg.write_bytes(b"\xff\xd8\xff\xe1" + struct.pack(">H", len(segment) + 2) + segment + rest)


def thumbnail_of(source: Path, work: Path) -> bytes:
    target = work / "miniature.jpg"
    run("ffmpeg", "-v", "error", "-y", "-i", str(source), "-vf", "scale=160:120", "-q:v", "6", str(target))
    return target.read_bytes()


def make_photo(directory: Path, name: str, kind: str, gps: bool, seed: int, portrait: bool) -> Template:
    if kind == "camera":
        width, height, grain, quality = 6000, 4000, "672x448", 5
        make, model = CAMERAS[seed % len(CAMERAS)]
    else:
        width, height, grain, quality = 4032, 3024, "448x336", 5
        make, model = PHONES[seed % len(PHONES)]
    jpeg = directory / f"{name}.jpg"
    ffmpeg_image(jpeg, width, height, seed, grain, quality)
    thumbnail = thumbnail_of(jpeg, directory) if kind != "heic" else None
    # Photo en hauteur : capteur en largeur et balise d'orientation, comme un iPhone.
    tiff, _ = build_exif(make, model, width, height, 6 if portrait else 1, gps, thumbnail)
    with_exif(jpeg, tiff)
    if kind == "heic":
        heic = directory / f"{name}.heic"
        run("sips", "-s", "format", "heic", str(jpeg), "--out", str(heic))
        jpeg.unlink()
        path = heic
    else:
        path = jpeg
    base, big, marks = find_tiff_marks(path.read_bytes())
    return Template(path, kind, gps, {key: base + value for key, value in marks.items()}, big)


def make_whatsapp(directory: Path, seed: int) -> Template:
    path = directory / f"whatsapp-{seed}.jpg"
    ffmpeg_image(path, 1600, 1200, seed, "400x300", 6)
    return Template(path, "whatsapp", False)


def make_screenshot(directory: Path, seed: int) -> Template:
    path = directory / f"capture-{seed}.png"
    run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s=2940x1912:r=1,hue=h={seed * 40}", "-frames:v", "1", str(path))
    return Template(path, "png", False)


VIDEO_DATE = "2000-01-01T00:00:00+0000"
VIDEO_PLACE = "+00.0000+000.0000+000.000/"


def make_video(directory: Path, kind: str, gps: bool, seed: int) -> Template:
    size, seconds, codec, extension = {
        "mov": ("1920x1080", 6, ["-c:v", "hevc_videotoolbox", "-b:v", "8M", "-tag:v", "hvc1"], "mov"),
        "mov4k": ("3840x2160", 4, ["-c:v", "hevc_videotoolbox", "-b:v", "30M", "-tag:v", "hvc1"], "mov"),
        "mp4": ("1920x1080", 8, ["-c:v", "libx264", "-preset", "veryfast", "-b:v", "12M"], "mp4"),
    }[kind]
    path = directory / f"{kind}-{seed}-{'gps' if gps else 'sans'}.{extension}"
    make, model = ("Apple", "iPhone 15 Pro") if kind != "mp4" else ("Google", "Pixel 8")
    metadata = [
        "-metadata", f"creation_time={VIDEO_DATE[:19]}Z",
        "-metadata", f"com.apple.quicktime.creationdate={VIDEO_DATE}",
        "-metadata", f"com.apple.quicktime.make={make}",
        "-metadata", f"com.apple.quicktime.model={model}",
    ]
    if gps:
        metadata += ["-metadata", f"com.apple.quicktime.location.ISO6709={VIDEO_PLACE}"]
    run(
        "ffmpeg", "-v", "error", "-y",
        "-f", "lavfi", "-i", f"testsrc2=s={size}:r=30:d={seconds},hue=h={seed * 50},noise=alls=6:allf=t",
        "-f", "lavfi", "-i", f"sine=frequency={300 + seed * 40}:duration={seconds}",
        *codec, "-c:a", "aac", "-b:a", "128k", "-shortest",
        "-movflags", "+faststart+use_metadata_tags", *metadata, str(path),
    )
    data = path.read_bytes()
    marks = {"vdate": data.find(VIDEO_DATE.encode()), "vdate_utc": data.find(f"{VIDEO_DATE[:19]}Z".encode())}
    if gps:
        marks["vplace"] = data.find(VIDEO_PLACE.encode())
    moov = data.find(b"moov") - 4
    moov_end = moov + struct.unpack_from(">I", data, moov)[0]
    for box in (b"mvhd", b"tkhd", b"mdhd"):
        at = data.find(box, moov, moov_end)
        index = 0
        while at >= 0:
            # Après le type : version (1 octet), drapeaux (3), puis dates de création et de modification.
            marks[f"{box.decode()}{index}"] = at + 4
            at = data.find(box, at + 4, moov_end)
            index += 1
    assert marks["vdate"] > 0 and (not gps or marks["vplace"] > 0), path
    return Template(path, kind, gps, marks)


def build_templates(directory: Path) -> dict[tuple[str, bool], list[Template]]:
    directory.mkdir(parents=True, exist_ok=True)
    templates: dict[tuple[str, bool], list[Template]] = {}

    def add(template: Template) -> None:
        templates.setdefault((template.kind, template.gps), []).append(template)
        print(f"  modèle {template.path.name} : {template.path.stat().st_size // 1024} Ko", flush=True)

    seed = 0
    for kind, variants in (("heic", 4), ("jpeg", 3), ("camera", 2)):
        for gps in (True, False):
            for index in range(variants):
                seed += 1
                add(make_photo(directory, f"{kind}-{seed}", kind, gps, seed, portrait=index % 3 == 2))
    for index in range(3):
        add(make_whatsapp(directory, 100 + index))
        add(make_screenshot(directory, index))
    for kind in ("mov", "mov4k", "mp4"):
        for gps in (True, False):
            add(make_video(directory, kind, gps, len(templates)))
    return templates


# ---------------------------------------------------------------------------
# Copies réécrites
# ---------------------------------------------------------------------------

libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
libc.clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]


def clone(source: Path, target: Path) -> None:
    if libc.clonefile(bytes(source), bytes(target), 0) != 0:
        shutil.copyfile(source, target)


def dms(value: float) -> bytes:
    value = abs(value)
    degrees = int(value)
    minutes = int((value - degrees) * 60)
    seconds = round(((value - degrees) * 60 - minutes) * 60 * 100)
    return struct.pack("<IIIIII", degrees, 1, minutes, 1, seconds, 100)


MAC_EPOCH = dt.datetime(1904, 1, 1, tzinfo=dt.timezone.utc)


def patch(template: Template, target: Path, moment: dt.datetime, lat: float, lon: float) -> None:
    with open(target, "r+b") as handle:

        def put(at: int | None, data: bytes) -> None:
            if at is not None and at >= 0:
                handle.seek(at)
                handle.write(data)

        marks = template.marks
        if template.kind in ("heic", "jpeg", "camera"):
            stamp = moment.strftime("%Y:%m:%d %H:%M:%S").encode() + b"\x00"
            for key in ("date0", "date1", "date2"):
                put(marks.get(key), stamp)
            offset = moment.strftime("%z")
            put(marks.get("offset"), f"{offset[:3]}:{offset[3:]}".encode() + b"\x00")
            if template.gps:
                swap = (lambda raw: b"".join(struct.pack(">I", n) for n in struct.unpack("<6I", raw))) if template.big_endian else (lambda raw: raw)
                put(marks.get("latref"), b"N\x00" if lat >= 0 else b"S\x00")
                put(marks.get("lat"), swap(dms(lat)))
                put(marks.get("lonref"), b"E\x00" if lon >= 0 else b"W\x00")
                put(marks.get("lon"), swap(dms(lon)))
        elif template.kind in ("mov", "mov4k", "mp4"):
            put(marks["vdate"], moment.strftime("%Y-%m-%dT%H:%M:%S%z").encode())
            put(marks.get("vdate_utc"), moment.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ").encode())
            if template.gps:
                put(marks["vplace"], f"{lat:+08.4f}{lon:+09.4f}+035.000/".encode())
            seconds = int((moment - MAC_EPOCH).total_seconds())
            for key, at in marks.items():
                if key[:4] in ("mvhd", "tkhd", "mdhd"):
                    handle.seek(at)
                    if handle.read(1) == b"\x00":  # version 0 : dates sur 32 bits
                        put(at + 4, struct.pack(">II", seconds, seconds))
    stamp = moment.timestamp()
    os.utime(target, (stamp, stamp))


# ---------------------------------------------------------------------------
# Bibliothèque
# ---------------------------------------------------------------------------


@dataclass
class Plan:
    kind: str
    folder: str
    name: str
    moment: dt.datetime
    lat: float
    lon: float
    gps: bool


def plan_library(count: int, rng: random.Random) -> list[Plan]:
    shares = {"heic": 0.52, "jpeg": 0.23, "camera": 0.12, "mov": 0.04, "mov4k": 0.01, "mp4": 0.02, "png": 0.04, "whatsapp": 0.02}
    counts = {kind: round(count * share) for kind, share in shares.items()}
    counts["heic"] += count - sum(counts.values())
    kinds = [kind for kind, n in counts.items() for _ in range(n)]
    rng.shuffle(kinds)

    start, end = dt.datetime(2014, 1, 1), dt.datetime(2026, 12, 10)
    span = (end - start).total_seconds()
    numbers = {"IMG": 1000, "DSC": 1, "PXL": 1}
    plans: list[Plan] = []
    loose = [kind for kind in kinds if kind in ("png", "whatsapp")]
    events = [kind for kind in kinds if kind not in ("png", "whatsapp")]

    position = 0
    while position < len(events):
        size = max(3, min(400, int(rng.lognormvariate(3.2, 0.9))))
        batch = events[position : position + size]
        position += size
        # Plus de photos les années récentes.
        moment = start + dt.timedelta(seconds=span * (rng.random() ** 0.6))
        place = HOME if rng.random() < 0.55 else rng.choice(TRIPS)
        name, lat0, lon0, radius = place
        zone = dt.timezone(dt.timedelta(hours=1 if moment.month in (11, 12, 1, 2, 3) else 2))
        if name in ("New York", "Montréal"):
            zone = dt.timezone(dt.timedelta(hours=-5))
        elif name == "Tokyo":
            zone = dt.timezone(dt.timedelta(hours=9))
        title = f"{moment:%Y-%m-%d} {rng.choice(EVENT_NAMES)} {name}"
        folder = f"{moment:%Y}/{title}"
        current = moment.replace(tzinfo=zone)
        for kind in batch:
            current += dt.timedelta(seconds=rng.expovariate(1 / 240))
            gps_share = {"camera": 0.3}.get(kind, 0.8)
            gps = rng.random() < gps_share
            lat = lat0 + rng.gauss(0, radius)
            lon = lon0 + rng.gauss(0, radius / max(0.2, math.cos(math.radians(lat0))))
            if kind == "camera":
                prefix, extension = "DSC", "JPG"
            elif kind == "mp4":
                prefix, extension = "PXL", "mp4"
            else:
                prefix = "IMG"
                extension = {"heic": "HEIC", "jpeg": "JPG", "mov": "MOV", "mov4k": "MOV"}[kind]
            numbers[prefix] += 1
            if prefix == "PXL":
                file_name = f"PXL_{current:%Y%m%d_%H%M%S}{numbers[prefix] % 1000:03d}.mp4"
            else:
                file_name = f"{prefix}_{numbers[prefix] % 10000:04d}.{extension}"
            plans.append(Plan(kind, folder, file_name, current, lat, lon, gps))

    for index, kind in enumerate(loose):
        moment = (start + dt.timedelta(seconds=span * (rng.random() ** 0.5))).replace(tzinfo=dt.timezone(dt.timedelta(hours=1)))
        if kind == "png":
            plans.append(Plan(kind, "Captures d’écran", f"Capture d’écran {moment:%Y-%m-%d à %H.%M.%S}.png", moment, 0, 0, False))
        else:
            plans.append(Plan(kind, "WhatsApp Images", f"IMG-{moment:%Y%m%d}-WA{index:04d}.jpg", moment, 0, 0, False))
    return plans


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", type=Path, help="dossier à créer (il ne doit pas exister)")
    parser.add_argument("--count", type=int, default=10_000)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--templates", type=Path, help="dossier des modèles (réutilisé s'il existe déjà)")
    args = parser.parse_args()

    if args.output.exists():
        sys.exit(f"{args.output} existe déjà : choisissez un dossier neuf.")
    templates_dir = args.templates or args.output.parent / f".{args.output.name}-modeles"
    started = time.monotonic()
    print("Modèles…", flush=True)
    manifest = templates_dir / "modeles.json"
    if manifest.exists():
        templates = {}
        for entry in json.loads(manifest.read_text()):
            template = Template(Path(entry["path"]), entry["kind"], entry["gps"], entry["marks"], entry["big_endian"])
            templates.setdefault((template.kind, template.gps), []).append(template)
    else:
        templates = build_templates(templates_dir)
        manifest.write_text(json.dumps([{**t.__dict__, "path": str(t.path)} for group in templates.values() for t in group], indent=1))

    rng = random.Random(args.seed)
    plans = plan_library(args.count, rng)
    print(f"Copies : {len(plans)} fichiers…", flush=True)
    for index, plan in enumerate(plans):
        candidates = templates.get((plan.kind, plan.gps)) or templates[(plan.kind, False)]
        template = candidates[index % len(candidates)]
        folder = args.output / plan.folder
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / plan.name
        while target.exists():
            target = target.with_stem(target.stem + "_1")
        clone(template.path, target)
        patch(template, target, plan.moment, plan.lat, plan.lon)
        if (index + 1) % 1000 == 0:
            print(f"  {index + 1}", flush=True)

    kinds: dict[str, int] = {}
    for plan in plans:
        kinds[plan.kind] = kinds.get(plan.kind, 0) + 1
    total = sum(path.stat().st_size for path in args.output.rglob("*") if path.is_file())
    folders = sum(1 for path in args.output.rglob("*") if path.is_dir())
    print(json.dumps({"fichiers": len(plans), "dossiers": folders, "taille_apparente_Go": round(total / 1e9, 1), "types": kinds, "duree_s": round(time.monotonic() - started)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
