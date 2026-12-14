# SnowCast data access

This static site lets a user draw a WGS84 rectangle, choose fields and inclusive
UTC dates, and copy or download Python that writes a regional NetCDF. It shares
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

The browser fetches these same-origin JSON routes. Python reads the versioned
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

Open the site, select **Latest day**, one variable and a small box. Save the
script in a fresh directory, run the pip command on its first line in a Python
environment, then run `python snowcast.py`. Inspect the result with
`python -c 'import xarray as xr; print(xr.open_dataset("snowcast.nc"))'`.
Both scripts replace their named output in the working directory on success.
Use HTTPS for clipboard support. The map needs access to Esri tile services.
The browser never contacts ECCC for model data.

## Data and time conventions

- **SnowCast** uses one published project per request. Drag the region, resize
  it, or type decimal degrees (negative west). The target button shows the full
  grid and the button beside the coordinates zooms to the selection. A dashed
  outline shows grid limits, including possible nodata cells. The script reads
  overlapping COG tiles with rioxarray and Dask, preserving native coordinates,
  units, masks and actual valid times. The output is `snowcast.nc`.
- The date picker spans the selected project's published snapshots. Older SWE
  and snow depth can be weekly, while temperature can have less history. The
  script keeps the union of selected timestamps, with NaN for missing fields.
  It never fills intervening days. The UI reports gaps and blocks empty fields
  and mismatched grids. Regenerate a script if a referenced file has expired.
- **HRDPS** uses 15 surface and near-surface fields directly from
  [ECCC's 2.5 km continental forecasts](https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/).
  The picker offers up to 28 recent complete UTC days within the
  [Datamart retention window](https://eccc-msc.github.io/open-data/msc-datamart/readme_en/).
  It allows the previous day's final run until 02 UTC to arrive. Hours 1–6 of
  consecutive six-hour cycles give one forecast per valid hour. Midnight comes
  from the previous 18 UTC run. An unavailable ECCC file stops the script.
- HRDPS transfers **24 full continental GRIB2 files per variable per day**.
  Start small. Python clips locally using 2-D geographic cell centres on the
  rotated grid, masks outside cells, and writes `hrdps.nc` with valid and
  forecast reference times. A box smaller than a grid cell can be empty.
  The 10 m U and V components follow the rotated grid. Downward shortwave
  and longwave fields preserve the GRIB energy totals (J/m²) since each
  forecast initialization. They reset every six hours in this series.
  [ECCC's data licence](https://eccc-msc.github.io/open-data/licence/readme_en/)
  applies. Neither script combines SnowCast and HRDPS grids.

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
SnowCast fixtures while HRDPS still generates real ECCC URLs. The production
build excludes demo assets.

```bash
python -m pip install 'rioxarray>=0.16' 'dask[array]' netCDF4
npm run check
npm test
npm run build:extract
npx playwright install chromium
npm run test:browser -- extract.spec.ts
```

The offline tests include a range-serving HTTP raster fixture and simulated
HRDPS fields. The generated HRDPS script requires cfgrib and ecCodes for live
downloads.
