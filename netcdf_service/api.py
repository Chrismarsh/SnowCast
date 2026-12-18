"""Same-origin JSON API and capability URLs for short-lived NetCDF files."""

import json
import logging
import os
import re
from http import HTTPStatus

from . import hpfx, stac
from .common import MAX_BODY, Invalid
from .jobs import Busy

BASE = "/api/exports"
HPFX = BASE + "/hpfx"
STAC = BASE + "/stac/"
ROUTE = re.compile(BASE + r"/([0-9a-f]{32})(/file)?")
HEADERS = [("Cache-Control", "no-store"), ("Referrer-Policy", "no-referrer"),
           ("X-Content-Type-Options", "nosniff")]


def _selection(env):
    length = env.get("CONTENT_LENGTH") or ""
    if not length.isdecimal() or len(length) > 8 or not 0 < int(length) <= MAX_BODY:
        raise Invalid("Missing or oversized selection. Use a Python or R script for large requests.")
    text = env["wsgi.input"].read(int(length))
    try:
        return json.loads(text.decode("utf-8"))
    except (ValueError, RecursionError):
        raise Invalid("Invalid JSON selection.") from None


def application(exports):
    def app(env, start_response):
        def reply(status, data, extra=(), media_type="application/json"):
            body = json.dumps(data).encode()
            start_response(f"{status} {HTTPStatus(status).phrase}", [
                *HEADERS, ("Content-Type", media_type), ("Content-Length", str(len(body))), *extra])
            return [] if method == "HEAD" else [body]

        path = env["PATH_INFO"]
        method = env["REQUEST_METHOD"]
        # A read-only STAC catalog shares the existing Apache proxy. It serves
        # metadata only, independently of the export worker and its queue.
        if path.startswith(STAC):
            if method not in ("GET", "HEAD"):
                return reply(405, {"error": "Read-only catalog."}, [("Allow", "GET, HEAD")])
            try:
                doc = stac.document(exports.root, path[len(STAC):])
            except (OSError, ValueError, TypeError, KeyError):
                logging.exception("Unable to read published SnowCast metadata")
                return reply(503, {"error": "SnowCast catalog is temporarily unavailable."})
            if doc is None:
                return reply(404, {"error": "Unknown or expired SnowCast catalog entry."})
            media_type = "application/geo+json" if doc["type"] == "Feature" else "application/json"
            return reply(200, doc, media_type=media_type)
        try:
            if not exports.thread.is_alive():
                return reply(503, {"error": "Export service unavailable. Use a Python or R script."})
            if path == HPFX and method != "POST":
                return reply(405, {"error": "Use POST to select an HPFX directory."}, [("Allow", "POST")])
            if path in (BASE, HPFX) and method == "POST":
                if env.get("HTTP_SEC_FETCH_SITE", "same-origin") != "same-origin":
                    return reply(403, {"error": "Submit selections from the data page."})
                if env.get("CONTENT_TYPE", "").partition(";")[0].strip().lower() != "application/json":
                    return reply(415, {"error": "Expected application/json."})
                selection = _selection(env)
                if path == HPFX:
                    files = hpfx.files(selection)
                    if files is None:
                        return reply(404, {"error": "No HPFX directory at this date or forecast hour."})
                    return reply(200, {"files": files})
                return reply(202, exports.submit(selection))
            match = ROUTE.fullmatch(path)
            if not match and path != BASE:
                return reply(404, {"error": "Unknown endpoint."})
            if method != "GET":
                allow = "GET, POST" if path == BASE else "GET"
                return reply(405, {"error": "Unsupported method."}, [("Allow", allow)])
            if path == BASE:
                return reply(200, {"enabled": True})
            key, download = match.groups()
            if not download:
                return reply(200, exports.status(key))
            filename, stream = exports.download(key)
            try:
                start_response("200 OK", [
                    *HEADERS, ("Content-Type", "application/x-netcdf"),
                    ("Content-Length", str(os.fstat(stream.fileno()).st_size)),
                    ("Content-Disposition", f'attachment; filename="{filename}"')])
                # Waitress streams from this descriptor and closes it on disconnect.
                return env["wsgi.file_wrapper"](stream)
            except BaseException:
                stream.close()
                raise
        except KeyError:
            return reply(404, {"error": "Export expired or unavailable. Please submit again."})
        except Invalid as exc:
            return reply(400, {"error": str(exc)})
        except hpfx.Unavailable as exc:
            return reply(502, {"error": str(exc)})
        except Busy as exc:
            return reply(429, {"error": str(exc)}, [("Retry-After", "5")])
        except Exception:
            logging.exception("Unexpected export error")
            return reply(500, {"error": "Export unavailable. Try a Python or R script."})

    return app
