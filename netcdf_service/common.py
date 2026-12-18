"""Limits shared by the HTTP supervisor and its single export worker."""

MAX_BYTES = 25 * 1024**2
MAX_WCS = 60
MAX_QUEUED = 5
MAX_STORAGE = 100 * 1024**2
MAX_MEMORY = 256 * 1024**2
TIMEOUT = 5 * 60
EXPIRY = 15 * 60
MAX_BODY = 128 * 1024


class Invalid(ValueError):
    """A selection or data error with a message safe to display in the UI."""
