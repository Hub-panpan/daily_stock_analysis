"""Confirmed AMV trend/brick formulas, calculated before display-window slicing."""


def calculate_indicators(bars):
    ema1 = ema2 = None
    closes = []
    totals = {n: 0.0 for n in (14, 28, 57, 114)}
    smooth1 = smooth2 = smooth3 = None
    previous_brick = None
    previous_delta = None
    result = []
    for i, bar in enumerate(bars):
        close = bar["close"]
        closes.append(close)
        ema1 = close if ema1 is None else ema1 + 2 / 11 * (close - ema1)
        ema2 = ema1 if ema2 is None else ema2 + 2 / 11 * (ema1 - ema2)
        for n in totals:
            totals[n] += close
            if i >= n:
                totals[n] -= closes[i - n]
        yellow = sum(totals[n] / n for n in totals) / 4 if i >= 113 else None
        recent = bars[max(0, i - 3):i + 1]
        high = max(b["high"] for b in recent)
        low = min(b["low"] for b in recent)
        # Flat range: neutral stochastic input; never divide by zero.
        position = (close - low) / (high - low) * 100 if high != low else 50.0
        var1 = 10 - position
        smooth1 = var1 if smooth1 is None else (smooth1 * 3 + var1) / 4
        smooth2 = position if smooth2 is None else (smooth2 * 5 + position) / 6
        smooth3 = smooth2 if smooth3 is None else (smooth3 * 5 + smooth2) / 6
        brick = max(0.0, smooth3 - smooth1 - 4)
        delta = brick - previous_brick if previous_brick is not None else 0
        blue = delta > 0 and previous_delta is not None and previous_delta < 0 and delta >= -previous_delta * 2 / 3
        result.append({
            "date": bar["date"], "white": ema2, "yellow": yellow,
            "brick": brick, "brick_previous": previous_brick,
            "brick_direction": 1 if delta > 0 else -1 if delta < 0 else 0,
            "brick_blue": blue,
        })
        previous_brick = brick
        previous_delta = delta
    return result


def replay_regimes(bars, thresholds, initial):
    """Two-day rule sums daily returns; it is not a compounded return."""
    state = initial
    result = []
    previous_return = 0.0
    for i, bar in enumerate(bars):
        if i:
            change = bar["close"] / bars[i - 1]["close"] - 1
            if change <= thresholds["short_daily"]:
                state = 0
            elif change >= thresholds["long_daily"] or change + previous_return >= thresholds["long_2d"]:
                state = 1
            previous_return = change
        result.append(state)
    return result


def amv_ma10_trade_signals(bars):
    """Daily close signals with following-open position changes."""
    held = False
    previous_return = 0.0
    for i in range(1, len(bars)):
        bar = bars[i]
        close = bar["close"]
        change = close / bars[i - 1]["close"] - 1
        two_day = change + previous_return
        previous_return = change
        ma10 = sum(item["close"] for item in bars[i - 9:i + 1]) / 10 if i >= 9 else None
        drop = change <= -0.023
        reasons = []
        if held:
            if drop:
                reasons.append("daily_drop")
            if ma10 is not None and close < ma10:
                reasons.append("below_ma10")
        elif not drop:
            if change >= 0.04:
                reasons.append("daily_rise")
            if two_day >= 0.04:
                reasons.append("two_day_rise")
        if reasons:
            held = not held
            yield {"date": bar["date"], "kind": int(held), "reasons": reasons}
