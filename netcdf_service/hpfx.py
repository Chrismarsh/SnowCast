"""Resolve QGIS file names from one public HPFX directory, never a data file."""

from datetime import date
from http.client import HTTPException
import re
import threading
from urllib.error import HTTPError
from urllib.request import Request, build_opener

from .common import Invalid
from .geomet import _NoRedirect
from .jobs import Busy

_ROOT = "https://hpfx.collab.science.gc.ca/"
_MAX_HTML = 2 * 1024**2
_MAX_FILES = 8192
_slot = threading.Lock()  # Keep the other HTTP threads free for exports and STAC.

# The public directories used by hpfxPlan in webui/src/extract/hpfx.ts.
# Only names below these fixed branches are accepted. Never join a URL
# supplied by a client or follow a redirect or a link from the listing.
_DATED = re.compile(r"""
    WXO-DD/(?:
        (?:
            model_(?:
                hrdps/continental/2\.5km | (?:hrdps|rdps|gdps)/stat-post-processing
              | (?:hrdlps|hrdpa|hrepa|nsrps-caldas)/2\.5km | (?:rdps|gdps|rdpa|rdaqa)/10km
              | (?:gdps|gdsps)/15km | (?:gdps-geml|gdwps|gewps)/25km | caps/3km | raqdps/10km/grib2
              | ciops/(?:(?:east|west)/2km|salish-sea/500m)
              | riops/netcdf/forecast/polar_stereographic/2d | giops/netcdf/(?:lat_lon|polar_stereographic)/2d
              | rdwps/(?:national/2\.5km|(?:erie|huron-michigan|ontario|superior)/1km)
              | rewps/great-lakes/grib2 | resps/atlantic-nw/9km | wcps/ocean-atmosphere/1km | ohps/slfe/100m
            )
          | ensemble/(?:reps/10km/grib2|geps/grib2/(?:raw|products))
        )/(?:[01][0-9]|2[0-3])/(?:[0-9]{3}/)?
      | analysis/precip/hrdpa_watershed/shapefile/(?:06|24)/
      | observations/xml/(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)/(?:hourly|today|yesterday)/
      | air_quality/aqhi/(?:atl|ont|pnr|pyr|que)/forecast/realtime/json/
      | coastal-flooding/risk-index/
    )
""", re.VERBOSE)
_TODAY = re.compile(r"""
    model_cansips/100km/(?:(?:forecast|hindcast)/[0-9]{4}/(?:0[1-9]|1[0-2])|verification/[0-9]{4})/
  | reanalysis_casr/casr(?:-land)?/v(?:2\.1|3\.2)/post-processing/
        (?:grid|watersheds/(?:nhn|nhs)/area(?:0[1-9]|1[01]))/
  | climate/(?:
        ahccd/geojson/historical/(?:annual|monthly|seasonal/(?:DJF|MAM|JJA|SON))/[A-Z]{2}/
      | cangrd/geotiff/historical/(?:annual|monthly_ens|seasonal/(?:DJF|MAM|JJA|SON))/(?:anomaly|trend)/
      | (?:cmip5|dcs)/netcdf/(?:historical|scenarios/RCP(?:2\.6|4\.5|8\.5))/
            (?:annual|monthly_ens|seasonal/(?:DJF|MAM|JJA|SON))/(?:anomaly|absolute)/
      | (?:indices|spei)/netcdf/(?:historical|scenarios/RCP(?:2\.6|4\.5|8\.5))/(?:SPEI-(?:1|3|12)/)?
      | (?:cmip6/100km|candcsu6/10km)/(?:historical|scenarios/ssp(?:126|245|370|585))/
    )
""", re.VERBOSE)
_LINK = re.compile(rb'href="([a-z0-9][a-z0-9_.+-]{0,250}\.(?:grib2|nc|tiff?|shp|xml|(?:geo)?json))"', re.I)


class Unavailable(Exception):
    """The HPFX listing is unavailable or exceeds the service limits."""


def _allowed(directory):
    if not isinstance(directory, str) or len(directory) > 160:
        return False
    day, _, path = directory.partition("/")
    if day == "today":
        return _TODAY.fullmatch(path)
    if not re.fullmatch("[0-9]{8}", day):
        return False
    try:
        date(int(day[:4]), int(day[4:6]), int(day[6:]))
    except ValueError:
        return False
    return _DATED.fullmatch(path)


def files(selection):
    """Return distinct, local file names, or None for a missing directory."""
    if not isinstance(selection, dict) or set(selection) != {"directory"} or not _allowed(selection["directory"]):
        raise Invalid("Choose a supported HPFX directory.")
    if not _slot.acquire(blocking=False):
        raise Busy("Another HPFX directory is loading. Try again shortly.")
    try:
        request = Request(_ROOT + selection["directory"], headers={"User-Agent": "SnowCast/1.0 (+https://snowcast.ca)"})
        with build_opener(_NoRedirect).open(request, timeout=12) as response:
            if response.status != 200 or response.headers.get_content_type() != "text/html":
                raise Unavailable("HPFX did not return a directory listing.")
            html = response.read(_MAX_HTML + 1)
        if len(html) > _MAX_HTML:
            raise Unavailable("This HPFX directory is too large. Open it directly.")
        names = set()
        for link in _LINK.finditer(html):
            names.add(link[1].decode("ascii"))
            if len(names) > _MAX_FILES:
                raise Unavailable("This HPFX directory has too many files. Open it directly.")
        return sorted(names)
    except HTTPError as exc:
        exc.close()
        if exc.code == 404:
            return None
        raise Unavailable("HPFX could not serve this directory. Try again later.") from None
    except (OSError, HTTPException):
        raise Unavailable("Could not read the HPFX directory. Try again later.") from None
    finally:
        _slot.release()
