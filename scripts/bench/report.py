#!/usr/bin/env python3
"""Met côte à côte les résultats de plusieurs parcours de mesure (fichiers .jsonl).

  python3 scripts/bench/report.py Chromium=web-chromium.jsonl WebKit=web-webkit.jsonl Mac=app.jsonl
"""

from __future__ import annotations

import json
import sys


def load(path: str) -> list[dict]:
    with open(path) as handle:
        return [json.loads(line) for line in handle if line.strip()]


def first(entries: list[dict], name: str, **match) -> dict:
    for entry in entries:
        if entry.get("name") == name and all(entry.get(key) == value for key, value in match.items()):
            return entry
    return {}


def seconds(ms) -> str:
    if ms is None or ms == "":
        return "—"
    ms = float(ms)
    return f"{ms / 1000:.1f} s" if ms >= 1000 else f"{ms:.0f} ms"


def rows(entries: list[dict]) -> dict[str, str]:
    index = first(entries, "index")
    imported = first(entries, "import", painted=True)
    first_items = first(entries, "import:first-items")
    scan = first(entries, "scan")
    frames = first(entries, "bench:import-frames")
    screen = first(entries, "bench:first-screen")
    scroll = first(entries, "bench:scroll")
    end = first(entries, "bench:jump-end")
    middle = first(entries, "bench:jump-middle")
    summary = first(entries, "bench:summary")
    memory = first(entries, "bench:memory")
    places = first(entries, "bench:places")
    lib = first(entries, "bench:library")

    def ready(entry: dict) -> str:
        if not entry:
            return "—"
        text = seconds(entry.get("ms"))
        return text if entry.get("complete", True) else f"> {text} ({entry.get('ready')}/{entry.get('total')})"

    out = {
        "Fichiers lus (cache / lus / illisibles)": f"{index.get('fromCache', 0) + index.get('reused', 0)} / {index.get('extracted', '—')} / {index.get('failed', '—')}" if index else "—",
        "Recherche des fichiers dans le dossier": seconds(scan.get("ms")) if scan else "—",
        "Premières photos affichées pendant l'import": f"{seconds(first_items.get('ms'))} ({first_items.get('items')} photos)" if first_items else "—",
        "Import complet, jusqu'à l'affichage": seconds(imported.get("ms")),
        "Saccades pendant l'import (images > 100 ms)": f"{frames.get('over100', '—')} (pire {seconds(frames.get('max'))})" if frames else "—",
        "Éléments dans la page (nœuds)": f"{lib.get('tiles', '—')} vignettes, {summary.get('domNodes', '—')} nœuds",
        "Premier écran de vignettes": ready(screen),
        "Défilement : images par seconde (médiane / pire)": f"{1000 / scroll['p50']:.0f} / pire {seconds(scroll.get('max'))}" if scroll.get("p50") else "—",
        "Défilement : vignettes déjà affichées": f"{scroll.get('shownWhileScrolling', '—')} %",
        "Défilement : rattrapage à l'arrêt": seconds(scroll.get("catchUpMs")),
        "Saut à la fin : vignettes affichées": ready(end),
        "Saut au milieu : vignettes affichées": ready(middle),
        "Tri par nom (toute la bibliothèque)": seconds(first(entries, "bench:sort-name").get("ms")),
        "Retour au tri par date": seconds(first(entries, "bench:sort-date").get("ms")),
        "Recherche « Tokyo »": seconds(first(entries, "bench:search").get("ms")),
        "Carte des lieux : repères affichés": f"{seconds(places.get('ms'))} ({places.get('markers', '—')} repères)" if places else "—",
        "Retour à la galerie": seconds(first(entries, "bench:back-to-gallery").get("ms")),
        "Ouverture d'une photo en grand": seconds(first(entries, "bench:viewer").get("ms")),
        "Mémoire maximale": f"{memory.get('appPeakMB')} + {memory.get('pagePeakMB')} Mo" if memory else (f"{summary.get('jsHeapMB')} Mo (JS)" if summary.get("jsHeapMB") else "—"),
        "Mémoire de la page à la fin du parcours": f"{memory['pageEndMB']} Mo" if memory.get("pageEndMB") is not None else "—",
    }
    return out


def main() -> None:
    runs = []
    for argument in sys.argv[1:]:
        label, _, path = argument.partition("=")
        runs.append((label, load(path)))
    tables = [(label, rows(entries)) for label, entries in runs]
    keys = list(tables[0][1])
    print("| Mesure | " + " | ".join(label for label, _ in tables) + " |")
    print("|---|" + "---|" * len(tables))
    for key in keys:
        print(f"| {key} | " + " | ".join(values.get(key, "—") for _, values in tables) + " |")

    for label, entries in runs:
        summary = first(entries, "bench:summary")
        if not summary:
            continue
        print(f"\n{label} — vignettes (durée médiane, attente médiane / 95e centile) :")
        for key, value in sorted(summary.get("thumbnails", {}).items(), key=lambda item: -item[1]["count"]):
            print(f"  {key:22} {value['count']:5} × {seconds(value['p50'])} ; attente {seconds(value['waitP50'])} / {seconds(value['waitP95'])}")
        print(f"{label} — lecture des métadonnées :")
        for key, value in sorted(summary.get("extraction", {}).items(), key=lambda item: -item[1]["totalS"]):
            print(f"  {key:22} {value['count']:5} × {seconds(value['p50'])} (95 % : {seconds(value['p95'])}) = {value['totalS']} s")


if __name__ == "__main__":
    main()
