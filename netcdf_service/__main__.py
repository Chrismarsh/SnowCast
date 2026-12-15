"""Run one local API supervisor behind the data subdomain's Apache proxy."""

import argparse
import logging
import os
from pathlib import Path


def main():
    from waitress import serve

    from .api import application
    from .common import MAX_BODY
    from .jobs import Exports

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("/var/www/html/v3"))
    parser.add_argument("--spool", type=Path, default=Path("/var/cache/snowcast-netcdf"))
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    os.umask(0o077)
    for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "GDAL_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[name] = "1"
    with Exports(args.root, args.spool) as exports:
        serve(application(exports), host="127.0.0.1", port=args.port, threads=4,
              connection_limit=32, channel_timeout=60, max_request_body_size=MAX_BODY + 1,
              inbuf_overflow=MAX_BODY + 1, max_request_header_size=16384)


if __name__ == "__main__":
    main()
