from io import BytesIO
import json
import pytest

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
