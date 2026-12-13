"""Read-only bridge to a separately running local Vibe Research UI server."""
from datetime import date
import os
from urllib.parse import urlsplit

import requests


_GLOBAL_CODES = ["usDJI", "usIXIC", "hkHSI", "hkHSTECH"]


def is_configured() -> bool:
    return bool(os.getenv("VIBE_REVIEW_ORIGIN", "").strip())


def _local_origin() -> str:
    origin = os.getenv("VIBE_REVIEW_ORIGIN", "").strip().rstrip("/")
    url = urlsplit(origin)
    if not origin:
        raise ValueError("Vibe Research review source is not configured")
    if (url.scheme != "http" or url.hostname not in {"127.0.0.1", "::1"}
            or url.username or url.password or url.path or url.query or url.fragment):
        raise ValueError("VIBE_REVIEW_ORIGIN must be an HTTP loopback origin")

    return origin


def local_page_url() -> str | None:
    try:
        return f"{_local_origin()}/daily-review"
    except ValueError:
        return None


def review_data(section: str, *, refresh: bool, live: bool, trade_date: date | None) -> dict:
    origin = _local_origin()
    with requests.Session() as client:
        # Keep loopback requests local and never follow an upstream redirect.
        client.trust_env = False
        options = {"timeout": (3, 80), "allow_redirects": False}
        if section == "page":
            payload = {"refresh": refresh}
            if live:
                payload["mode"] = "live"
            response = client.post(f"{origin}/api/page/review", json=payload, **options)
        elif section == "global":
            response = client.post(f"{origin}/api/fetch", json={
                "endpoint": "tx_quotes_batch", "args": {"codes": _GLOBAL_CODES}, "refresh": refresh,
            }, **options)
        else:
            if trade_date is None:
                raise ValueError("A trading date is required for review tiers")
            response = client.get(f"{origin}/api/view/review_tiers", params={
                "date": trade_date.isoformat(), **({"refresh": 1} if refresh else {}),
            }, **options)
        if response.status_code != 200:
            raise requests.RequestException(f"Vibe Research returned HTTP {response.status_code}")
        payload = response.json()
        if not isinstance(payload, dict) or (
            section == "page" and (
                not isinstance(payload.get("blocks"), list)
                or not isinstance(payload.get("context"), dict)
            )
        ):
            raise requests.RequestException("Vibe Research returned an invalid review response")
        return payload
