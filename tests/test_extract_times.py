from io import BytesIO
import json
import pytest
from urllib.error import URLError

from scripts import refresh_extract_times as times
from scripts.refresh_extract_times import archive_range, publish, weather_ranges


def test_forecast_and_analysis_periods(tmp_path):
    tree = b"""<WMS_Capabilities xmlns="http://www.opengis.net/wms"><Layer>
        <Layer><Name>forecast</Name>
        <Dimension name="reference_time">2026-12-14T00:00:00Z/2026-12-16T12:00:00Z/PT6H</Dimension>
        <Dimension name="time">2026-12-18T12:00:00Z</Dimension></Layer>
        <Layer><Name>extra</Name><Dimension name="reference_time">2026-12-13T00:00:00Z</Dimension></Layer>
        <Layer><Name>analysis</Name>
        <Dimension name="time">2026-12-15T12:00:00Z,2026-12-16T12:00:00Z</Dimension></Layer>
        </Layer></WMS_Capabilities>"""
    periods = weather_ranges(BytesIO(tree), {"forecast": "A", "extra": "A", "analysis": "B"})
    assert periods == {"A": ("2026-12-13", "2026-12-16"), "B": ("2026-12-15", "2026-12-16")}
    archive = archive_range('<a href="today/"/><a href="20261216/"/><a href="20261026/"/>')
    output = tmp_path / "coverage.json"
    publish(output, periods, archive)
    assert json.loads(output.read_text())["archive"] == ["2026-10-26", "2026-12-16"]
    previous = output.read_bytes()
    with pytest.raises(ValueError):
        publish(output, periods, archive[::-1])
    assert output.read_bytes() == previous
    with pytest.raises(ValueError):
        weather_ranges(BytesIO(tree), {"unknown": "new"})
    with pytest.raises(ValueError):
        archive_range("<html>Outage</html>")


def test_refresh_replaces_snapshot_after_both_providers_succeed(tmp_path, monkeypatch):
    output = tmp_path / "coverage.json"
    output.write_text("old snapshot")
    responses = iter([
        b'<WMS_Capabilities><Layer><Name>forecast</Name><Dimension name="reference_time">2026-12-18</Dimension></Layer></WMS_Capabilities>',
        b'<a href="20261217/"/><a href="20261218/"/>',
    ])
    monkeypatch.setattr(times, "urlopen", lambda *_args, **_kwargs: BytesIO(next(responses)))
    times.refresh(output, {"forecast": "A"}, allow_stale=True)
    snapshot = json.loads(output.read_text())
    assert snapshot["weather"] == {"A": ["2026-12-18", "2026-12-18"]}
    assert snapshot["archive"] == ["2026-12-17", "2026-12-18"]


def offline(*_args, **_kwargs):
    raise URLError("provider unavailable")


@pytest.mark.parametrize("failure", ["weather", "archive"])
def test_build_keeps_valid_snapshot_without_redating_it(tmp_path, monkeypatch, capsys, failure):
    output = tmp_path / "coverage.json"
    publish(output, {"A": ["2026-12-15", "2026-12-16"]}, ["2026-10-26", "2026-12-16"])
    previous = output.read_bytes()
    checked = json.loads(previous)["checked"]
    def response(url, **_kwargs):
        if failure == "archive" and url == times.WEATHER:
            return BytesIO(b'<WMS_Capabilities><Layer><Name>forecast</Name><Dimension name="time">2026-12-18</Dimension></Layer></WMS_Capabilities>')
        return offline()
    monkeypatch.setattr(times, "urlopen", response)
    times.refresh(output, {"forecast": "A"}, allow_stale=True)
    assert output.read_bytes() == previous
    assert f"Using snapshot from {checked}" in capsys.readouterr().err
    with pytest.raises(URLError):
        times.refresh(output, {"forecast": "A"})
    assert output.read_bytes() == previous


@pytest.mark.parametrize("bad", ["missing", "json", "product", "timestamp", "timezone", "basic_timestamp", "dates", "date_format"])
def test_build_rejects_missing_or_invalid_fallback(tmp_path, monkeypatch, bad):
    output = tmp_path / "coverage.json"
    value = {"checked": "2026-12-16T12:00:00+00:00", "weather": {"A": ["2026-12-15", "2026-12-16"]},
             "archive": ["2026-10-26", "2026-12-16"]}
    if bad == "product": value["weather"] = {"B": ["2026-12-15", "2026-12-16"]}
    if bad == "timestamp": value["checked"] = "bad date"
    if bad == "timezone": value["checked"] = "2026-12-16T12:00:00"
    if bad == "basic_timestamp": value["checked"] = "20261216T120000+00:00"
    if bad == "dates": value["archive"].reverse()
    if bad == "date_format": value["archive"][0] = "20261026"
    if bad != "missing": output.write_text("{" if bad == "json" else json.dumps(value))
    previous = output.read_bytes() if output.exists() else None
    monkeypatch.setattr(times, "urlopen", offline)
    with pytest.raises(RuntimeError, match="no valid saved snapshot"):
        times.refresh(output, {"forecast": "A"}, allow_stale=True)
    assert (output.read_bytes() if output.exists() else None) == previous
