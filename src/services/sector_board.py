"""Shared sector signal calculations."""
import math
from calendar import monthrange
from datetime import date


def window_start(day):
    """First retained date, twelve calendar months before the target session."""
    index = day.year * 12 + day.month - 1 - 12
    year, month = divmod(index, 12)
    month += 1
    return date(year, month, min(day.day, monthrange(year, month)[1]))


def trim(rows, day):
    cutoff = window_start(day).isoformat()
    return [row for row in rows if cutoff <= row["date"] <= day.isoformat()]


def analyze(rows):
    from src.services.market_series_indicators import calculate_indicators
    from src.services.stock_diagnosis_service import _b1_series, evaluate_historical_rule

    for i, bar in enumerate(rows):
        if (i and bar["date"] <= rows[i - 1]["date"]) or not all(
            math.isfinite(bar[k]) and bar[k] > 0 for k in ("open", "high", "low", "close", "volume", "amount")
        ):
            raise ValueError("Invalid sector history")
        bar["change"] = 100 * (bar["close"] / rows[i - 1]["close"] - 1) if i else None
        bar["change_pct"] = bar["change"]
    lines = calculate_indicators(rows)
    series = _b1_series(rows)
    for n, bar in enumerate(rows, 1):
        bar.update(lines[n - 1], signals=[])
        if n >= 114:
            for rule in ("B1", "B2"):
                result = evaluate_historical_rule(
                    "规则" + rule, rows[:n], lines[:n], b1_series=tuple(s[:n] for s in series),
                )
                if result["status"] == "matched":
                    bar["signals"].append(rule)
    return rows
