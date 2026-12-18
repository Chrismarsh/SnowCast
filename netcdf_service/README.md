# Direct NetCDF downloads on Rocky Linux

**Download NetCDF** prepares small SnowCast and GeoMet selections on the same
host as the [data page](../webui/extract/README.md). Apache proxies only
`/api/exports` to one local Python service. All existing catalogue aliases,
tiles and COGs stay where they are. No database, broker or model installation
is needed. The browser generates Python and R download scripts even when
the service is offline. They run on the user’s computer. The Rocky Linux
host does not need R.

The service reads local, aligned, north-up EPSG:4326 SnowCast COGs from
`/var/www/html/v3`. It requests HRDPS, GDPS, CAPS and HRDPA subsets directly
from `https://geo.weather.gc.ca/geomet`. The worker resolves published asset
IDs or known GeoMet coverage IDs. The browser sends the box, fields, asset
IDs or UTC times and conversion choices. The service never executes the
generated scripts or fetches a URL supplied by the browser.

The same proxy also serves a [QGIS STAC catalogue](../webui/extract/README.md#connect-to-qgis)
at `/api/exports/stac/catalog.json`. Read-only GET and HEAD requests use
the current local `site.json` and project catalogues. They do not queue
exports or open, copy or proxy rasters. QGIS reads the linked COGs directly
from `https://snowcast.ca/v3/data/`. Refresh the QGIS Browser to see newly
published dates. Snapshot links can expire as older files are removed.

For QGIS archive links, the data page sends one relative directory to
`POST /api/exports/hpfx`. The service reads the listing from the fixed
`hpfx.collab.science.gc.ca` host and returns only filenames. Only supported
product paths are accepted. Redirects are disabled. The user's QGIS
installation reads the selected data file from ECCC. No files are staged
on the SnowCast host and this lookup does not use the NetCDF queue.

## Limits

| Resource | Behaviour |
| --- | --- |
| Active jobs | One worker process, plus up to five waiting requests in order of arrival |
| File delivery | One active file transfer. Busy clients can retry the same file |
| Memory | systemd caps the **whole service** at 256 MiB with swap disabled. Each job gets a fresh child process |
| Uncompressed grid values | 25 MiB per request, counting 4 bytes × width × height × variables × unique times, including missing slots. Coordinates, metadata and compression overhead are separate |
| Temporary NetCDF files | 100 MiB total including the active partial file. The worker's file size limit is the remaining budget |
| GeoMet | At most 60 WCS requests per job including samples needed to convert accumulations |
| Time | Five minutes per running job, excluding queue time. Completed files expire after 15 minutes. Active transfers can finish |
| Request body | 128 KiB of JSON. Full GRIB2 archive downloads use the local scripts |
| HPFX directory lookups | One at a time, 12-second socket timeout, at most 2 MiB of HTML and 8,192 distinct filenames |

The UI estimates eligibility and the service checks it again. Larger requests
can use the Python or R script. Each job has an unguessable URL. Anyone with
the URL can access the result until expiry, so treat access logs as private.
A restart clears pending jobs and temporary results. Changing the selection
stops browser polling and automatic delivery. Any submitted job will still
run within its limits.

## 1. Build and upload

These instructions assume the existing HTTPS virtual host for
`data.snowcast.ca`, an Apache document root at `/var/www/html/snowcast-data`
and a working v3 publication. Adjust the host and document root as needed.
Build on the development machine with Node 24 and Python 3. The data-page build
refreshes its date index automatically using Python's standard library.
Run from the repository root.
Substitute your SSH login for `USER@HOST`.

```bash
(cd webui && npm ci && npm run build:extract)
rsync -rt --exclude __pycache__ netcdf_service/ USER@HOST:~/snowcast-netcdf-src/
rsync -rt webui/dist-extract/ USER@HOST:~/snowcast-data-dist/
```

## 2. Install the service on the host

On Rocky Linux 10 install the system Python 3.12. On Rocky Linux 9.4 or
newer use `sudo dnf install python3.12 python3.12-pip` instead. The remaining
commands use `python3.12` in both cases. Check disk space before installing.
A fresh x86-64 environment used about 242 MiB in testing, in addition to
the file budget and any OS package updates.

```bash
df -h /opt /var/cache /var/www/html
sudo dnf install python3 python3-pip
python3.12 --version
id snowcast-netcdf || sudo useradd --system --user-group --no-create-home \
  --home-dir /nonexistent --shell /sbin/nologin snowcast-netcdf

cd ~/snowcast-netcdf-src
sudo install -d -m 0755 /opt/snowcast-netcdf/netcdf_service
sudo install -m 0644 ./*.py fields.json requirements.txt /opt/snowcast-netcdf/netcdf_service/
sudo python3.12 -m venv /opt/snowcast-netcdf/venv
sudo /opt/snowcast-netcdf/venv/bin/python -m pip install --no-cache-dir \
  --only-binary=:all: -r /opt/snowcast-netcdf/netcdf_service/requirements.txt
sudo /opt/snowcast-netcdf/venv/bin/python -m pip check

sudo -u snowcast-netcdf test -r /var/www/html/v3/site.json
sudo -u snowcast-netcdf test -r /var/www/html/v3/data/western-cordillera/catalog.json
sudo install -m 0644 snowcast-netcdf.service /etc/systemd/system/
sudo restorecon -RF /opt/snowcast-netcdf /etc/systemd/system/snowcast-netcdf.service
sudo systemd-analyze verify /etc/systemd/system/snowcast-netcdf.service
sudo systemctl daemon-reload
sudo systemctl enable --now snowcast-netcdf.service
sudo systemctl status snowcast-netcdf.service --no-pager
curl -fsS http://127.0.0.1:8765/api/exports
```

Expect `{"enabled": true}`. The service account needs read access to published
catalogues and their COGs, with search permission on parent directories.
Keep code and the virtual environment owned by root. systemd creates a
private, writable `/var/cache/snowcast-netcdf` outside the document root.
Reserve it for this service alone. The unit clears its export files at stop
and the supervisor removes leftovers at startup. Supply `--root PATH` on
the unit's `ExecStart` line if the v3 publication lives elsewhere. Use the
same resolved paths in the data site's catalogue aliases.

## 3. Connect Apache and publish the UI

Check that `proxy_module` and `proxy_http_module` are loaded.

```bash
sudo httpd -M | grep -E 'proxy(_http)?_module'
sudo httpd -S
```

Inside the existing **data subdomain's HTTPS VirtualHost** add the following
before any catch-all proxy or rewrite. Keep the existing two
`/snowcast/` aliases. Leave port 8765 bound to loopback and closed externally.

```apache
ProxyRequests Off
ProxyPass        "/api/exports" "http://127.0.0.1:8765/api/exports" connectiontimeout=3 timeout=60 retry=0
ProxyPassReverse "/api/exports" "http://127.0.0.1:8765/api/exports"
<Location "/api/exports">
    LimitRequestBody 131072
</Location>
```

Keep SELinux enforcing. Check `getsebool httpd_can_network_connect`.
If SELinux denies the Apache proxy connection, the standard setting
`sudo setsebool -P httpd_can_network_connect on` permits outbound network
connections for **all httpd processes**. Use a narrower site policy if
required by your host. The service needs outbound DNS and HTTPS to GeoMet
and, for archive listings, `hpfx.collab.science.gc.ca`.
If using a Content Security Policy, include `'self'` and
`https://geo.weather.gc.ca` in `connect-src`.

```bash
sudo apachectl configtest && sudo systemctl reload httpd
curl -fsS https://data.snowcast.ca/api/exports
sudo rsync -rt --chmod=D755,F644 ~/snowcast-data-dist/ /var/www/html/snowcast-data/
sudo restorecon -RF /var/www/html/snowcast-data
```

## 4. Check delivery

1. Reload the data page. Select SnowCast, one variable, **Latest day** and a
   small box. Click **Download NetCDF**. Check that `snowcast.nc` opens with
   `xarray.open_dataset("snowcast.nc", decode_coords="all")` on your workstation.
2. Select HRDPS, 2 m air temperature and **Latest time**. The service
   retrieves one GeoMet subset and the browser saves `hrdps_geomet.nc`.
   Compare the coordinates, timestamp and values against the output of either script.
3. Select a larger area or longer period. When the page reports a limit,
   verify that both Python and R script downloads still work.
4. Check that the catalogue below lists a child link for each published
   project and variable. Select SnowCast → **View in QGIS** and try **Copy URL**
   under STAC. In the QGIS Browser add a STAC connection and open a date.
5. Choose HPFX HRDPS and open **View in QGIS**. A recent run with a published
   field should show a GRIB2 filename and **Copy URL**. The following check
   requests just the listing for yesterday's 00 UTC run at lead 006.

```bash
curl -fsS https://data.snowcast.ca/api/exports/stac/catalog.json | python3.12 -m json.tool
day=$(date -u -d yesterday +%Y%m%d)
curl -fsS https://data.snowcast.ca/api/exports/hpfx \
  -H 'Content-Type: application/json' \
  -d "{\"directory\":\"${day}/WXO-DD/model_hrdps/continental/2.5km/00/006/\"}" \
  | python3.12 -c 'import json, sys; print(len(json.load(sys.stdin)["files"]), "HPFX files")'
sudo journalctl -u snowcast-netcdf.service -n 60 --no-pager
sudo systemctl show snowcast-netcdf.service -p MemoryCurrent -p MemoryMax -p MemorySwapMax
sudo du -sh /var/cache/snowcast-netcdf
```

If the NetCDF button is disabled, read the message below it. If the STAC
link is missing, check the catalogue response for the selected project.
For HTTP 503 check the unit and Apache error log. For an SELinux denial check
`sudo ausearch -m AVC -ts recent`. A full queue or busy file transfer returns
HTTP 429. A forecast may expire while queued. Refresh GeoMet times and try a
smaller selection if the service reports a provider error.

## Updating or disabling

For an existing NetCDF installation, include the updated `api.py` and
both `stac.py` and `hpfx.py` in the service package. The upload and
`./*.py` install steps above include all three. No additional Apache rule,
Python dependency, scheduled task or v3 viewer rebuild is required.
Direct SnowCast raster, Datamart and GeoMet links work with just the new
static build. STAC browsing and HPFX file lookup need the updated service.

To update, repeat the upload, stop the unit at a quiet time, copy the new
service files including `fields.json`, install the requirements and unit,
run `sudo systemctl daemon-reload` and `sudo systemctl restart snowcast-netcdf`,
then publish the matching static build. Restarting discards active requests.

To revert to the static page, remove the proxy block from the data
virtual host, run `sudo apachectl configtest && sudo systemctl reload httpd`
and `sudo systemctl disable --now snowcast-netcdf`. Reload the page.
If you changed an SELinux boolean, check for other services depending on it
before restoring its previous value.

## Local development

With the SnowCast development dependencies installed, generate the demo
from the repository root. Use a separate environment for the service.

```bash
python scripts/make_multisite_demo.py
python3.12 -m venv /tmp/snowcast-export-venv
/tmp/snowcast-export-venv/bin/python -m pip install -r netcdf_service/requirements.txt
/tmp/snowcast-export-venv/bin/python -m netcdf_service \
  --root webui/public/demo-site --spool "$(mktemp -d)"
```

In another terminal run `cd webui && npm ci && SNOWCAST_NETCDF=1 npm run dev -- --host 127.0.0.1`.
Open [the demo](http://127.0.0.1:5173/extract/?demo). GeoMet requests go to
the real service. The default Vite configuration keeps this proxy off.
Run `python -m pytest -q tests/test_netcdf_*.py` from the repository root
with the runner test dependencies. The tests use local fixtures.
