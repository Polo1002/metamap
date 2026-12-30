#!/usr/bin/env python3
"""Fabrique src/data/fuseaux.tsv à partir de la table des fuseaux horaires du système.

    python3 -I scripts/places/build_zones.py [/usr/share/zoneinfo/zone.tab] [src/data/fuseaux.tsv]

zone.tab (base IANA, domaine public) est fourni avec macOS et Linux : pays, position d'une ville
repère et nom de chaque fuseau. On en garde le nom, le pays et la position (au millième de degré) :
de quoi connaître hors ligne l'heure du lieu où une vidéo a été filmée.
"""

import re
import sys
from pathlib import Path


def degrees(text: str) -> int:
    """« +4852 » ou « -0740023 » (degrés, minutes, secondes) en millièmes de degré."""
    sign, digits = text[0], text[1:]
    seconds = int(digits[-2:]) if len(digits) > 5 else 0
    body = digits[:-2] if len(digits) > 5 else digits
    value = int(body[:-2]) + int(body[-2:]) / 60 + seconds / 3600
    return round(value * 1000) * (-1 if sign == "-" else 1)


def main() -> None:
    source = Path(sys.argv[1] if len(sys.argv) > 1 else "/usr/share/zoneinfo/zone.tab")
    target = Path(sys.argv[2] if len(sys.argv) > 2 else "src/data/fuseaux.tsv")
    rows = []
    for line in source.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        country, position, zone = line.split("\t")[:3]
        lat, lon = re.fullmatch(r"([+-]\d+)([+-]\d+)", position).groups()
        rows.append(f"{zone}\t{country}\t{degrees(lat)}\t{degrees(lon)}")
    header = [
        "# Fuseaux horaires : base IANA (https://www.iana.org/time-zones), domaine public.",
        "# Extrait de zone.tab par scripts/places/build_zones.py : nom, pays, latitude et longitude d'une ville repère en millièmes de degré.",
    ]
    target.write_text("\n".join(header + sorted(rows)) + "\n", encoding="utf-8")
    print(f"{len(rows)} fuseaux écrits dans {target}")


if __name__ == "__main__":
    main()
