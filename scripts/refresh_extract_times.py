"""Publish a small UTC date index for the standalone SnowCast dataset picker.

Run on the build host or from cron. This reads two public catalogues, never
rasters. Use one streaming parse instead of 6,000 per-field WMS requests.
"""
import argparse
import csv
from datetime import date, datetime, timezone
import json
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from urllib.request import urlopen
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1] / "webui"
WEATHER = "https://geo.weather.gc.ca/geomet?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities"
HPFX = "https://hpfx.collab.science.gc.ca/"


def weather_ranges(source, products):
    """Merge the run dates of forecasts and the valid dates of analyses."""
    ranges = {}
    for _, layer in ElementTree.iterparse(source):
        if not layer.tag.endswith("}Layer") and layer.tag != "Layer":
            continue
        name = layer.findtext("{*}Name")
        product = products.get(name)
        if product:
            dims = {d.get("name"): d.text for d in layer.findall("{*}Dimension")}
            reference = dims.get("reference_time")
            # The seasonal product also includes verification layers with
            # their own dates. Show the run period of its forecasts.
            if product != "GeoMet:CanSIPS" or reference:
                values = re.findall(r"\d{4}-\d\d-\d\d", reference or dims.get("time") or "")
                if values:
                    low, high = min(values), max(values)
                    before, after = ranges.get(product, (low, high))
                    ranges[product] = (min(low, before), max(high, after))
        layer.clear()
    missing = set(products.values()) - ranges.keys()
    if missing:
        raise ValueError(f"Missing Weather metadata for {sorted(missing)}")
    return ranges


def archive_range(html):
    days = [datetime.strptime(day, "%Y%m%d").date().isoformat()
            for day in re.findall(r'href="(\d{8})/"', html)]
    if not days:
        raise ValueError("No dated HPFX folders found")
    return min(days), max(days)


def publish(path, weather, archive):
    for start, end in [*weather.values(), archive]:
        if date.fromisoformat(start) > date.fromisoformat(end):
            raise ValueError("Dates out of order")
    data = {"checked": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "weather": weather, "archive": archive}
    # Readers can continue using the previous file during a failed update.
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", dir=path.parent, delete=False) as tmp:
        output = Path(tmp.name)
        json.dump(data, tmp, indent=2, sort_keys=True)
        tmp.write("\n")
    output.chmod(0o644)
    output.replace(path)


def saved_snapshot(path, products):
    """Only fall back to a complete, dated index for this field inventory."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if (not isinstance(data, dict) or not isinstance(data.get("checked"), str)
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})", data["checked"])
            or not isinstance(data.get("weather"), dict)
            or set(data["weather"]) != set(products.values()) or "archive" not in data):
        raise ValueError("Incomplete saved coverage snapshot")
    if datetime.fromisoformat(data["checked"].replace("Z", "+00:00")).tzinfo is None:
        raise ValueError("Saved coverage timestamp must include a time zone")
    for span in [data["archive"], *data["weather"].values()]:
        if (not isinstance(span, list) or len(span) != 2
                or any(not isinstance(day, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) for day in span)):
            raise ValueError("Invalid saved coverage dates")
        if date.fromisoformat(span[0]) > date.fromisoformat(span[1]):
            raise ValueError("Saved coverage dates out of order")
    return data


def refresh(output, products, allow_stale=False):
    try:
        with urlopen(WEATHER, timeout=90) as response:
            weather = weather_ranges(response, products)
        with urlopen(HPFX, timeout=30) as response:
            archive = archive_range(response.read(1024 * 1024).decode("utf-8"))
        publish(output, weather, archive)
    except Exception as error:
        if not allow_stale:
            raise
        try:
            previous = saved_snapshot(output, products)
        except (OSError, ValueError, TypeError) as invalid:
            raise RuntimeError(f"Coverage refresh failed ({error}); no valid saved snapshot at {output}: {invalid}") from error
        print(f"WARNING: Could not refresh coverage: {error}. Using snapshot from {previous['checked']}.", file=sys.stderr)
        return
    print(f"Indexed {len(weather)} GeoMet products and HPFX dates {archive} in {output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "extract" / "public" / "coverage.json")
    parser.add_argument("--allow-stale", action="store_true", help="Keep a valid saved snapshot if refreshing fails")
    args = parser.parse_args()
    with (ROOT / "src/extract/catalogue/weather.tsv").open(encoding="utf-8") as table:
        products = {row["id"]: row["dataset"] for row in csv.DictReader(table, delimiter="\t")}
    refresh(args.output, products, args.allow_stale)


if __name__ == "__main__":
    main()
