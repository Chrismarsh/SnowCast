# SnowCast data access

Search by dataset, variable, height or identifier. Each source has its own
**Temporal coverage** entry. Forecast rows show run dates in UTC and the
maximum lead. Other rows show observation, analysis, projection or archive
dates. The bounds are the outer range across fields and may include gaps.
Use the source controls to check individual fields, stations and cycles.

Choose **Point** for station and location records or **Spatial** for grids,
areas, tracks and maps. **Spatial resolution** filters by the published
spacing in metres, kilometres or degrees. Products with several grid sizes
match any of their sizes. **Grid / type** names the geometry for records
without a regular grid. **No grid** groups those products. A missing grid
spacing is labelled **Grid size unknown**.

The selected dataset includes a short description and a link to its
documentation. Choose **Info** beside any variable, collection or product to
inspect its source identifier, definition, level, units and dates where
available. For supported GeoMet forecasts, the panel also explains how
**Convert accumulations** affects the downloaded values. Opening **Info**
leaves your selection unchanged.

The map selects a region where a source supports regional downloads or local
clipping. It does not preview the selected variable. Expand the map for a
larger drawing area or drag the divider to resize the right side. On a phone
the region, times and download controls follow the field list.

| Source | Download path |
| --- | --- |
| SnowCast | Published project COGs, cropped locally or by the optional NetCDF service |
| GeoMet Weather and Climate WCS | Python or R to regional NetCDF, plus direct NetCDF for supported land fields |
| GeoMet API | Direct subset links and scripts for gridded collections and GeoJSON features, including points |
| HPFX | Regional subsets of supported grids, stations and polygons, native files, or directories for individual stations and issues |
| Datamart | Existing hourly HRDPS series assembled from consecutive runs |

The static site builds independently of the v3 viewer. The page checks for
the optional [NetCDF service](../../netcdf_service/README.md) at
`/api/exports` on startup. Only local SnowCast files and the existing 109
approved GeoMet fields are eligible for direct NetCDF export.
The 25 MiB and 60 GeoMet request limits still apply. Additional
sources use the user's computer for data transfers. **Download NetCDF** stays
visible with an explanation when a selection or the service is unavailable.

## Connect to QGIS

Choose **View in QGIS** at the top of the download sidebar. On a phone,
the sidebar follows the variables. Copy the URL or path into the indicated
QGIS connection. Regional GeoMet links use the current
box and time controls. SnowCast, HPFX and Datamart files retain their full
extent. The **Convert accumulations** option only applies to downloads.
Check the dates on any saved links to rolling archives.

- **SnowCast, all projects** — In the [QGIS Browser](https://docs.qgis.org/3.44/en/docs/user_manual/working_with_ogc/ogc_client_support.html#stac-client),
  right-click **STAC → New STAC Connection**. Paste
  `https://data.snowcast.ca/api/exports/stac/catalog.json`. Expand a project
  and variable, then add a UTC snapshot to the map. Use the Browser for
  this browsable catalogue. It has no STAC API search endpoint. This option
  appears once the [updated service](../../netcdf_service/README.md#updating-or-disabling)
  lists the selected project.
- **SnowCast, one snapshot** — Choose a variable and time within your
  selection. In **Data Source Manager → Raster → Protocol → HTTP/HTTPS/FTP**,
  paste the URL into **URI**. This works even on the static site. QGIS
  reads numerical values from the original cloud-optimized GeoTIFF over
  HTTP. A saved link expires when the publication drops that snapshot.
- **GeoMet Weather and Climate** — Add a **WMS/WMTS** connection using the
  selected layer or the whole service. Choose a time in QGIS. Try
  `EPSG:4326` if QGIS cannot determine the extent. WMS supplies styled maps.
  For numerical values, pick a layer and time and use **Regional GeoTIFF**.
  This issues a single WCS 2.0.1 GetCoverage request with the same box,
  resolution and run or climate band as the download script. Use the script
  for OHPS grids that need a longitude shift.
- **GeoMet API grids** — Choose a file to open the selected field and
  experiment. Each URL matches the corresponding subset in the sidebar.
  CanSIPS hindcast uses CoverageJSON and remains a download.
- **GeoMet API feature collections** — Choose **WFS / OGC API – Features**,
  set the version to **OGC API – Features**, paste `https://api.weather.gc.ca/`
  and search for the copied collection ID. For a preview of up to 1,000
  features from your selection, paste the regional path in **Vector → File**.
- **Datamart** — Choose a field and valid UTC hour. The URL uses the same
  HRDPS run and lead as the hourly scripts, including the previous day's
  18 UTC run for midnight.

For **regional rasters**, paste the full URL in **Raster → File**, click
**Add** and choose **No** if QGIS offers streaming. GeoMet generates the
subset on demand and may reject range requests. For large or slow responses,
save the file locally first. Some longitude/latitude climate files omit the
CRS. Assign `EPSG:4326` to those layers if prompted.

### HPFX files

Choose an archive directory and forecast lead if your request covers several.
The page checks one listing on demand through the [Python service](../../netcdf_service/README.md).
The same filters used by the scripts select files for the chosen variables
and experiment. Filter long lists by date, field or percentile. If the
lookup is unavailable, the dialog links to the archive directory directly.

| File | QGIS Data Source Manager |
| --- | --- |
| GRIB2 or GeoTIFF | **Raster → Protocol → HTTP/HTTPS/FTP** |
| NetCDF | **Raster → File** and paste the complete `NETCDF:https://…nc#mode=bytes` URI. This needs [NetCDF byte-range support](https://docs.unidata.ucar.edu/netcdf-c/current/netcdf_byterange.html). If slow or unsupported, download the file first. Assign `EPSG:4326` for CanDCS-U6 if prompted. |
| GeoJSON or shapefile | **Vector → Protocol → HTTP/HTTPS/FTP**. For HRDPA watershed polygons, the related layer-specific WMS URL also works in WFS 2.0.0. |
| Weather summary XML | **Vector → File**. Paste the whole path with the coordinate swap option and set the layer CRS to `EPSG:4326`. |

**View GeoMet in QGIS** identifies a related service. Check its own fields and
dates. For instance, the SWOB partners connection supplies station locations.
NAEFS station XML, Scribe, Meteocode, DPQPE and 24-hour radar GIFs, and
coastal outlook graphics have no verified QGIS connection.

## Deploy on the SnowCast Apache host

The example uses `data.snowcast.ca` and a dedicated document root. Substitute
your hostname, user and paths. Point its DNS at the v3 host and provision TLS
for that name. Create the new directory with the usual web content permissions
and SELinux context. From the repository root, use Node 24 and Python 3 to build,
then upload only the new site.

```bash
(cd webui && npm ci && npm run build:extract)
rsync -rt --protect-args webui/dist-extract/ USER@HOST:/var/www/html/snowcast-data/
```

Inside the new HTTPS virtual host, alongside its TLS directives, use Apache
`mod_alias` to expose the current JSON files from v3. Keep v3's existing
public read access to those files.

```apache
ServerName data.snowcast.ca
DocumentRoot "/var/www/html/snowcast-data"
<Directory "/var/www/html/snowcast-data">
    Options -Indexes
    AllowOverride None
    Require all granted
</Directory>

AliasMatch "^/snowcast/site[.]json$" "/var/www/html/v3/site.json"
AliasMatch "^/snowcast/data/([a-z][a-z0-9_-]*)/catalog[.]json$" "/var/www/html/v3/data/$1/catalog.json"
```

The browser fetches these same-origin JSON routes. Both scripts read the versioned
COGs directly from `https://snowcast.ca/v3/` with HTTP range requests. No CORS
changes, duplicate rasters or catalogue sync are needed. Keep publishing to v3
as usual. A new page load picks up the current catalogues. If using a separate
host, reverse proxy those same two JSON routes to the matching v3 paths.

On Rocky Linux, check the configuration and reload the server. Verify both JSON
responses and the site's root page.

```bash
sudo apachectl configtest && sudo systemctl reload httpd
curl -fsS https://data.snowcast.ca/snowcast/site.json | python -m json.tool
curl -fsS https://data.snowcast.ca/snowcast/data/western-cordillera/catalog.json | python -m json.tool
```

Use HTTPS for clipboard support. The map needs access to Esri tile services.
For GeoMet the browser reads layer metadata directly from
`https://geo.weather.gc.ca` and `https://api.weather.gc.ca`. Allow both in
`connect-src` if setting a Content Security Policy. No R installation on the
host is required. Enable HTTP compression for JavaScript, CSS and JSON. The
search index is bundled locally so typing does not query ECCC.

## Keep the date column current

The deployment includes `coverage.json`. `npm run build:extract` automatically
refreshes the copy in `webui/extract/public/` before Vite copies it into the build.
This uses Python 3's standard library. It streams the Weather WMS capabilities
once and reads the HPFX root directory; it never fetches weather files or sends
the roughly 40 MB capabilities document to page visitors. A December 2026 check
took about 10 seconds, but the duration depends on the providers and connection.

If refreshing fails, the build warns and retains a valid, complete saved snapshot
with its original timestamp. A missing or invalid snapshot fails the build.
To deliberately build offline without attempting the refresh, run
`npm --prefix webui run --ignore-scripts build:extract` from the repository root.
CI uses this offline path. For a strict refresh without building, run
`npm --prefix webui run refresh:coverage` or `python3 scripts/refresh_extract_times.py`.

For a deployed site, schedule the command below under an account with write
access to the document root. Adjust the repository and interpreter paths
for your Rocky host. Run it once manually to verify permissions. An example
cron entry updates the small file every six hours without a rebuild.

```cron
17 */6 * * * /usr/bin/python3 /opt/SnowCast/scripts/refresh_extract_times.py --output /var/www/html/snowcast-data/coverage.json
```

The script replaces the file atomically on success. A build host can run the
same command and transfer the resulting JSON with rsync if the web server
has no external network access. Avoid immutable caching on this file.
After 48 hours the picker uses general labels or approximate window lengths,
with the last measured range in the details. SnowCast dates always come
from the published projects. The index does not control which dates the
download service or the WCS scripts accept.

The field inventory is versioned separately in
[`src/extract/catalogue`](../src/extract/catalogue). The December 2026 inventory
contains 6,123 GeoMet Weather coverages, 8,534 Climate coverages, 104 API
collections and 80 HPFX groups. The API and WCS overlap. Counts are per
service and do not represent unique scientific products. New products and
identifier changes require an inventory review and a rebuild.

## Download data with a script

Choose **SnowCast**, one variable, **Latest day** and a small box. Select
**Downloads**, then choose **Python** or **R** above the code. The preview
opens by default and updates as you edit the selection. Save the script in
a fresh directory. Switching languages keeps the region, variables and UTC times.

| Button | Install the packages listed on the first line | Run in the script directory |
| --- | --- | --- |
| **Download Python script** | Run the `pip install` command in your Python environment | `python snowcast.py` |
| **Download R script** | Run the `install.packages(...)` command in R | `Rscript snowcast.R` |

Both examples write `snowcast.nc` in the working directory. A successful
rerun can replace the file. Inspect the result with `ncdf4::nc_open("snowcast.nc")`
in R or `xarray.open_dataset("snowcast.nc")` in Python. **Copy code** copies
the same script for use in an editor or notebook. GeoMet Weather WCS downloads in R use
`ncdf4`. SnowCast, Climate WCS and local GRIB clipping also use `terra`.
Use **Show code** to collapse or reopen the preview.

## Data and time conventions

- **SnowCast** uses one published project per request. Drag the region, resize
  it, or type decimal degrees (negative west). The target button shows the full
  grid and the button beside the coordinates zooms to the selection. A dashed
  outline shows grid limits, including possible nodata cells. The script reads
  overlapping COG tiles with rioxarray and Dask in Python or terra in R, preserving native coordinates,
  units, masks and actual valid times. The output is `snowcast.nc`.
- The date picker spans the selected project's published snapshots. Older SWE
  and snow depth can be weekly, while temperature can have less history. The
  script keeps the union of selected timestamps, with NaN for missing fields.
  It never fills intervening days. The UI reports gaps and blocks empty fields
  and mismatched grids. Regenerate a script if a referenced file has expired.
- **HRDPS · Recent archive** uses 15 surface and near-surface fields directly from
  [ECCC's 2.5 km continental forecasts](https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/).
  The picker offers up to 28 recent complete UTC days within the
  [Datamart retention window](https://eccc-msc.github.io/open-data/msc-datamart/readme_en/).
  It allows the previous day's final run until 02 UTC to arrive. Hours 1–6 of
  consecutive six-hour cycles give one forecast per valid hour. Midnight comes
  from the previous 18 UTC run. An unavailable ECCC file stops the script.
- This archive transfers **24 full continental GRIB2 files per variable per day**.
  Start small. Both scripts clip locally using 2-D geographic cell centres on the
  rotated grid, mask outside cells, and write `hrdps.nc` with valid and
  forecast reference times. A box smaller than a grid cell can be empty.
  The 10 m U and V components follow the rotated grid. Downward shortwave
  and longwave fields preserve the GRIB energy totals (J/m²) since each
  forecast initialization. They reset every six hours in this series.
  [ECCC's data licence](https://eccc-msc.github.io/open-data/licence/readme_en/)
  applies. Each script handles one product at a time.

## GeoMet subsets

Select **GeoMet** and choose a product. **Land modelling** contains the
curated fields below. **All variables** includes the other coverages.
Search by name, height, group or WCS coverage ID. Filtering preserves
checked fields. **Selected** shows the fields included in your request.
**Downloads** jumps to the download controls.

| Product | Published grid | Fields | Output |
| --- | --- | ---: | --- |
| Continental HRDPS | 2.5 km | 36 | `hrdps_geomet.nc` |
| GDPS | 15 km | 32 | `gdps.nc` |
| Arctic CAPS (experimental) | 3 km | 35 | `caps.nc` |
| HRDPA precipitation analysis | 2.5 km | 6 | `hrdpa.nc` |

- **LSM** selects 2 m temperature and specific humidity, surface pressure,
  total precipitation, incoming shortwave and longwave radiation, and wind
  speed. **CHM** adds direction at the selected wind height. Select 10 or 40 m
  and configure your model's reference heights accordingly. Other presets
  select wind at both heights, all available 40 m variables or land states and
  energy fluxes. These are field selections. Check model-specific units and
  conventions before using them as forcing.
- **HRDPA** offers preliminary and final 6 h totals and 24 h totals ending
  at 06 or 12 UTC. Choose one stage and one window for a time series.
  Daily windows overlap and the timestamp is the end of the period.
- Forecasts use one common initialization, with **Start time** and **End time**
  inclusive in UTC. The page queries the matching
  [WMS time dimensions](https://eccc-msc.github.io/open-data/msc-geomet/wms_en/#handling-time)
  for each selected field. It carries the advertised forecast leads across
  runs and keeps the union of valid times. GDPS spacing changes with lead
  time. Missing samples stay NaN, and a field with no times in the window
  blocks generation. HRDPA uses absolute times without a run. Select
  **Refresh** to discover new runs and regenerate a script if a run expires.
- The script makes one [WCS GetCoverage](https://eccc-msc.github.io/open-data/msc-geomet/wcs_en/)
  request per field and time, plus any preceding samples needed for
  differencing. It requests a regular WGS84 grid, nearest-neighbour resampled
  at approximately the product spacing at the box centre. Keep the entire
  box within the grid since out-of-domain cells can be returned as zeros.
  The web map is limited to ±85° latitude. The HRDPA service envelope ends at
  66.6° N. For HRDPS on the native rotated grid use the recent archive.
- **Convert accumulations** is on by default. The script differences running
  totals within the selected run, using zero at the forecast origin when no
  prior sample is advertised. Radiation becomes mean W m⁻² over the interval.
  Precipitation becomes mm for that interval. Small negative precipitation
  increments down to −0.0001 mm are treated as rounding noise and set to zero.
  Larger decreases produce a warning and a missing value. This only affects
  converted precipitation. Each converted field includes
  an interval duration in seconds. There is no interval ending at lead zero.
  Uncheck to keep raw totals (J m⁻² or mm). Fixed 1 h amounts, instantaneous
  rates, HRDPA analyses and snowpack SWE are never differenced. Keep total
  precipitation separate from its phase components. Air temperatures remain
  in °C and soil temperatures in K.

## Additional GeoMet and HPFX products

- **Other WCS fields** use the published layer dimensions. A mixed selection
  produces raw values for every field. Land-only conversion and direct export
  become available again when the other fields are deselected. Each extended
  request is limited to 32 fields, 5,000 tiles, and 4 million cells per tile
  with at most 4,096 pixels on either axis. Climate WCS uses GeoTIFF and
  named bands for years or months. The timestamp of a fixed-period statistic
  is the start of its period. See the [GeoMet WCS guide](https://eccc-msc.github.io/open-data/msc-geomet/wcs_en/).
- **GeoMet API** lets you select collections and then the available grid
  properties, periods or members. Where a collection offers experiments,
  check one or more for its chosen field. Each field and experiment pair has
  a separate download link and filename. The file format depends on the collection.
  CanSIPS hindcasts use CoverageJSON. Pick a box spanning several grid cells
  for coarse products. For features, the scripts save paginated GeoJSON,
  including station and geometry attributes. Dates appear for collections
  that support a datetime filter.
- **HPFX** lists surface and near-surface fields through 40 m, including
  point products. The archive date picker supports up to 60 days per script.
  These are file archive dates, which can differ from the forecast times.
  A directory may have only a subset of the listed fields. Use a short
  period initially. Read the scope shown before running the script.
- **Climate experiments** in HPFX share the field selection. Each checked
  experiment lists its matching fields. Unavailable combinations are flagged
  and omitted. For example, CanDCS-U6 historical files have no anomalies.
  Monthly DCS has no anomalies and monthly CMIP5 has only temperature
  anomalies. Review these rules in `hpfx.ts` when refreshing the catalogue.
  Climate WCS publishes a separate layer per field, period and experiment.
  Filtering its layers keeps checked layers in **Selected**.
- **Clip to download area** is on by default for supported HPFX files.
  For NetCDF, GRIB2 and GeoTIFF, both scripts transfer full source files
  temporarily, select cell centres within the map box and save regional
  NetCDF files. Allow enough disk space for a full input file and the
  outputs. Multi-group GRIBs can produce several files. For NetCDF inputs
  and mixed-format CAPS, R requires the NetCDF Operators command `ncks`
  on your PATH. The generated code lists the other dependencies.
- **HPFX features** use station positions or, for CaSR watersheds, the
  published representative point. HRDPA watershed polygons and coastal
  flood polygons are clipped to the box and saved as GeoJSON. Weather
  summaries retain matching stations in XML. Hydrometric CSVs are selected
  using each archive day's station list. Scripts report and skip stations
  missing from that list. AQHI supports regional selection for forecasts
  alone. Turn off clipping to save native files. Some reports and images
  lack usable coordinates and offer native downloads only.
- **Station and issue directories** for NAEFS, SWOB-ML, SWOB partners, city
  weather, marine weather, climate stations and long-term climate extremes
  open on HPFX for individual file selection. Use the GeoMet API option for
  regional station subsets where available.

## Local development

With the repository's Python dependencies installed, run from the repository root.

```bash
python scripts/make_multisite_demo.py
cd webui
npm ci
npm run dev -- --host 127.0.0.1
```

Open [the live catalogue view](http://127.0.0.1:5173/extract/) or
[the synthetic multi-project demo](http://127.0.0.1:5173/extract/?demo).
Vite proxies only the JSON paths for the live view. The demo uses local
SnowCast fixtures. GeoMet still reads real ECCC metadata and the generated
scripts download real weather data. The production
build excludes demo assets. To test direct downloads locally, start the
[Python service](../../netcdf_service/README.md#local-development) and launch
Vite with `SNOWCAST_NETCDF=1` to proxy `/api/exports` to localhost.

```bash
python -m pip install 'rioxarray>=0.16' 'dask[array]' netCDF4 scipy
npm run check
npm test
npm run build:extract
npx playwright install chromium
npm run test:browser -- e2e/extract
```

The offline tests include a range-serving HTTP raster fixture and simulated
GRIB and WCS responses. Install R with `ncdf4`, `terra`, `jsonlite`, `xml2`
and the external `ncks` command to run the R integration tests locally.
The native archive requires cfgrib and ecCodes
in Python or a GDAL build with rotated GRIB2 support in R. For a GeoMet
smoke test choose a small box,
a single forecast field and **Latest time**. Run the downloaded script and
inspect the time, forecast reference time, lat/lon and units in the NetCDF.
