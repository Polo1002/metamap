#!/usr/bin/env python3
"""Fabrique src/data/villes.tsv à partir du fichier cities15000.txt de GeoNames.

    python3 -I scripts/places/build_cities.py <cities15000.txt> [src/data/villes.tsv]

Le fichier d'origine (villes de plus de 15 000 habitants, licence CC BY 4.0) se télécharge sur
https://download.geonames.org/export/dump/cities15000.zip. On n'en garde que le nom, le pays et la
position (au millième de degré, une centaine de mètres) et la population (en milliers, pour estimer
l'étendue de la ville) : de quoi nommer hors ligne la ville d'une photo. Les quartiers et
arrondissements (« Lyon 03 », « Paris 16 Passy », « Quinze-Vingts » qui partage le code de commune de
Paris) et les lieux abandonnés ou disparus sont écartés.
"""

import re
import sys
from datetime import date
from pathlib import Path

# Types de lieux habités écartés : quartier, abandonné, historique, détruit.
SKIPPED = {"PPLX", "PPLQ", "PPLH", "PPLW"}
# Arrondissement : « Paris 16 Passy », « Marseille 08 », « Paris 13e Arrondissement ».
DISTRICT = re.compile(r"^(.+?) \d{1,2}(?:e|er)?(?: .*)?$")


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    source = Path(sys.argv[1])
    target = Path(sys.argv[2] if len(sys.argv) > 2 else "src/data/villes.tsv")

    rows = []
    communes = {}
    for line in source.read_text(encoding="utf-8").splitlines():
        fields = line.split("\t")
        if len(fields) != 19 or fields[7] in SKIPPED:
            continue
        name, country = fields[1].strip(), fields[8].strip().upper()
        if not name or len(country) != 2 or "\t" in name:
            continue
        lat, lon = round(float(fields[4]) * 1000), round(float(fields[5]) * 1000)
        population = max(1, round(int(fields[14] or 0) / 1000))
        row = (country, name, lat, lon, population)
        rows.append(row)
        # Même code de commune (le niveau le plus fin des divisions) : une partie de la même ville.
        if fields[13].strip():
            commune = (country, fields[10], fields[11], fields[12], fields[13])
            communes.setdefault(commune, []).append((int(fields[14] or 0), row))

    parts = set()
    for members in communes.values():
        members.sort(key=lambda member: -member[0])
        parts.update(row for _, row in members[1:])
    rows = [row for row in rows if row not in parts]
    print(f"{len(parts)} quartiers écartés (même commune qu'une ville plus peuplée)")

    # Un arrondissement n'est écarté que si la ville elle-même figure dans la liste, dans le même pays.
    known = {(row[0], row[1]) for row in rows}
    districts = [row for row in rows if (m := DISTRICT.match(row[1])) and (row[0], m.group(1)) in known]
    for row in districts:
        rows.remove(row)
    print(f"{len(districts)} arrondissements écartés, par exemple : {', '.join(row[1] for row in districts[:6])}")

    rows.sort()
    header = [
        "# Villes de plus de 15 000 habitants : GeoNames (https://www.geonames.org/), licence CC BY 4.0.",
        f"# Extrait le {date.today().isoformat()} par scripts/places/build_cities.py :"
        " nom, pays, latitude et longitude en millièmes de degré, population en milliers.",
    ]
    body = [f"{name}\t{country}\t{lat}\t{lon}\t{population}" for country, name, lat, lon, population in rows]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join(header + body) + "\n", encoding="utf-8")
    print(f"{len(rows)} villes écrites dans {target} ({target.stat().st_size // 1024} Ko)")


if __name__ == "__main__":
    main()
