"""Crypto spot market. Only completed UTC sessions feed the strategy engine."""
from datetime import date, datetime, timezone
from math import isfinite
from threading import Lock
from time import monotonic

import requests

from src.services.index_board_service import aggregate_bars
from src.services.market_series_indicators import calculate_indicators
from src.services.stock_diagnosis_service import StockDiagnosisService, _weekly_b1


class QuoteUnavailable(ValueError):
    pass


SYMBOLS = ("ETHUSDT", "BTCUSDT", "DOGEUSDT", "BNBUSDT")
_locks = {symbol: Lock() for symbol in SYMBOLS}
_cache = {}
_four_cache = {}
_DAY = 86_400_000


def parse_bars(rows, now, interval=_DAY):
    if not isinstance(rows, list) or len(rows) < 3:
        raise QuoteUnavailable()
    bars = []
    previous = None
    for row in rows:
        if not isinstance(row, list) or len(row) < 7:
            raise QuoteUnavailable()
        start = int(row[0])
        if start % interval or int(row[6]) != start + interval - 1 or (previous is not None and start != previous + interval):
            raise QuoteUnavailable()
        previous = start
        o, h, low, c, v = map(float, row[1:6])
        if not (all(map(isfinite, (o, h, low, c, v))) and v >= 0 and 0 < low <= min(o, c) <= max(o, c) <= h):
            raise QuoteUnavailable()
        stamp = datetime.fromtimestamp(start / 1000, timezone.utc)
        bars.append(dict(date=stamp.date().isoformat() if interval == _DAY else stamp.isoformat(),
                         opened=start // 1000,
                         open=o, high=h, low=low, close=c, volume=v,
                         change_pct=(c / bars[-1]["close"] - 1) * 100 if bars else None))
    if bars[-1]["opened"] != int(now.timestamp()) // (interval // 1000) * (interval // 1000):
        raise QuoteUnavailable()
    quote = bars.pop()
    return bars, quote


def weekly_snapshot(bars):
    # Daily bars are contiguous. Exclude partial weeks at both ends of the window.
    start = (-date.fromisoformat(bars[0]["date"]).weekday()) % 7
    end = start + (len(bars) - start) // 7 * 7
    if end <= start:
        return None
    weeks = aggregate_bars(bars[start:end], "weekly")
    for week in weeks:
        week["date"] = week["period_end"]
    lines = calculate_indicators(weeks)
    markers = []
    for i in range(1, len(weeks) + 1):
        rule = _weekly_b1(weeks[:i], lines[:i])
        if rule["status"] == "matched":
            markers.append({"date": weeks[i - 1]["date"], "group": "B1", "rules": [rule["name"]]})
    return {"date": weeks[-1]["date"], "bars": weeks, "indicators": lines,
            "rules": [rule], "signals": {"markers": markers}}


def fetch_bars(period, seconds, limit, now, symbol):
    try:
        response = requests.get("https://data-api.binance.vision/api/v3/klines",
                                params={"symbol": symbol, "interval": period, "limit": limit},
                                timeout=(3, 10))
        response.raise_for_status()
        return parse_bars(response.json(), now, seconds * 1000)
    except (requests.RequestException, ValueError, TypeError, OverflowError, OSError) as exc:
        raise QuoteUnavailable() from exc


def eth_snapshot(symbol="ETHUSDT"):
    with _locks[symbol]:
        now = datetime.now(timezone.utc)
        cached = _cache.get(symbol)
        if cached and monotonic() < cached[0] and cached[1]["quote"]["date"] == now.date().isoformat():
            return cached[1]
        from src.services.eth_monitor import market
        from src.storage import get_db

        bars, quote = market(get_db(), "1d", now, symbol)
        result = StockDiagnosisService.diagnose_bars({
            "bars": bars, "indicators": calculate_indicators(bars),
            "change": bars[-1]["change_pct"], "date": bars[-1]["date"],
            "quote": quote, "updated": now.isoformat(),
        }, "daily")
        result["rules"] = [rule for rule in result["rules"] if rule["period"] == "daily"]
        result["weekly"] = weekly_snapshot(bars)
        _cache[symbol] = monotonic() + 30, result
        return result


def _short_hits(j, lines, i):
    return {
        "kdj": bool(j[i-2] <= j[i-1] > 80 and j[i] < j[i-1]),
        "brick": bool(lines[i]["brick_direction"] < 0 <= lines[i-1]["brick_direction"]),
    }


def short_confirmation_at(j, lines, i):
    return all(_short_hits(j, lines, i).values())


def _four_hour_rules(j, lines):
    from src.services.eth_monitor import confirmation_at

    rules = []
    directions = {-1: "下降", 0: "持平", 1: "上升"}
    evidence = [
        "J 值 " + " → ".join(f"{v:.2f}" for v in j[-3:]),
        "砖形图 " + " → ".join(directions[line["brick_direction"]] for line in lines[-2:]),
    ]
    for side, hits, names, conditions in (
        ("long", confirmation_at(j, lines, -1),
         ("4H KDJ转头", "4H 砖形图转红", "双多确认"),
         ("前一根 J 值低于 20 且未上升，本根回升", "前一根砖形值未上升，本根上升")),
        ("short", _short_hits(j, lines, -1),
         ("4H KDJ高位转头", "4H 砖形图转绿", "双空确认"),
         ("前一根 J 值高于 80 且未下降，本根回落", "前一根砖形值未下降，本根下降")),
    ):
        factors = [dict(name=conditions[k], status="passed" if hits[key] else "failed",
                        evidence=evidence[k], actual=None, operator=None, threshold=None, reason=None)
                   for k, key in enumerate(("kdj", "brick"))]
        for name, parts in zip(names, ([factors[0]], [factors[1]], factors)):
            matched = all(part["status"] == "passed" for part in parts)
            rules.append(dict(name=name, period="4h", side=side, factors=parts,
                              status="matched" if matched else "unmatched"))
    return rules


def four_hour_snapshot(symbol="ETHUSDT"):
    """Label completed bars by Beijing close time, matching alert timestamps."""
    from src.services.eth_monitor import CN, FOUR, confirmation_at, market
    from src.services.stock_diagnosis_service import _b1_series
    from src.storage import get_db

    with _locks[symbol]:
        now = datetime.now(timezone.utc)
        boundary = int(now.timestamp()) // FOUR
        cached = _four_cache.get(symbol)
        if cached and cached[0] == boundary:
            return cached[1]
        closed, _ = market(get_db(), "4h", now, symbol)
        bars = [dict(bar, date=datetime.fromtimestamp(bar["opened"] + FOUR, CN).strftime("%Y-%m-%d %H:%M"))
                for bar in closed]
        lines = calculate_indicators(bars)
        j = _b1_series(bars)[0]
        names = {"kdj": "4H KDJ转头", "brick": "4H 砖形图转红"}
        labels = {"kdj": "KDJ", "brick": "转红"}
        markers = []
        for i in range(113, len(bars)):
            hits = confirmation_at(j, lines, i)
            if short_confirmation_at(j, lines, i):
                markers.append(dict(date=bars[i]["date"], group="short_double",
                                    rules=["4H KDJ高位转头", "4H 砖形图转绿"]))
            keys = [key for key in names if hits[key]]
            if keys:
                markers.append(dict(date=bars[i]["date"], group="+".join(labels[k] for k in keys),
                                    rules=[names[k] for k in keys]))
        rules = _four_hour_rules(j, lines)
        result = dict(date=bars[-1]["date"], bars=bars, indicators=lines, rules=rules,
                      signals=dict(markers=markers))
        _four_cache[symbol] = boundary, result
        return result
