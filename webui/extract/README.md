# SnowCast data access

This static site lets a user draw a WGS84 rectangle, choose fields and inclusive
UTC dates, and download data as a regional NetCDF using Python or R. The
optional [NetCDF service and Rocky Linux installation guide](../../netcdf_service/README.md)
adds a **Download NetCDF** button for small SnowCast and GeoMet selections.
The page checks `/api/exports` at startup and offers both scripts
on static-only hosts and for the full HRDPS archive. It shares
SnowCast's catalogue reader, basemaps and appearance controls. It builds
independently of the v3 viewer and needs no new model jobs or application server.

## Deploy on the SnowCast Apache host

The example uses `data.snowcast.ca` and a dedicated document root. Substitute
your hostname, user and paths. Point its DNS at the v3 host and provision TLS
for that name. Create the new directory with the usual web content permissions
and SELinux context. From the repository root, build with Node 24 and upload
only the new site.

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
`https://geo.weather.gc.ca/geomet`. If you set a Content Security Policy, allow
`https://geo.weather.gc.ca` in `connect-src`. The scripts make the data requests
from the user's computer. No R installation on the host is required.

## Download data with a script

Choose **SnowCast**, one variable, **Latest day** and a small box. Select
**Downloads**, then **Python** or **R** under **Download data with a script**.
Save the script in a fresh directory. Each script includes the selected region,
variables and UTC times. Switching languages keeps the selection.

| Button | Install the packages listed on the first line | Run in the script directory |
| --- | --- | --- |
| **Download Python script** | Run the `pip install` command in your Python environment | `python snowcast.py` |
| **Download R script** | Run the `install.packages(...)` command in R | `Rscript snowcast.R` |

Both examples write `snowcast.nc` in the working directory. A successful
rerun can replace the file. Inspect the result with `ncdf4::nc_open("snowcast.nc")`
in R or `xarray.open_dataset("snowcast.nc")` in Python. **Copy code** copies
the same script for use in an editor or notebook. GeoMet downloads in R need
only `ncdf4`. SnowCast and the native archive also use `terra`.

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

Pick a product in the **ECCC GeoMet** group. The sidebar searches by name,
height, group and WCS coverage ID. Filtering preserves checked fields.
Use **Downloads** to jump to the download options. Both scripts use the same
GeoMet times, grid and accumulation settings.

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
npm run test:browser -- extract.spec.ts
```

The offline tests include a range-serving HTTP raster fixture and simulated
GRIB and WCS responses. Install R with `ncdf4` and `terra` to run the R
integration tests locally. The native archive requires cfgrib and ecCodes
in Python or a GDAL build with rotated GRIB2 support in R. For a GeoMet
smoke test choose a small box,
a single forecast field and **Latest time**. Run the downloaded script and
inspect the time, forecast reference time, lat/lon and units in the NetCDF.
