"""Local factor evidence for stock diagnosis, with explicit rule coverage."""
from math import isfinite
from operator import ge, gt, le, lt

import pandas as pd

from src.services.index_board_service import aggregate_bars
from src.services.market_series_indicators import calculate_indicators
from src.services.watchlist_observation_service import WatchlistObservationService


_COMPARISONS = {"<": lt, ">": gt, "<=": le, ">=": ge}


def _factor(name, actual=None, operator=None, threshold=None, reason=None, *, disabled=False):
    if disabled:
        state = "disabled"
    elif reason:
        state = "unverified"
    elif actual is None or threshold is None:
        state = "insufficient"
    else:
        passed = _COMPARISONS[operator](actual, threshold)
        state = "passed" if passed else "failed"
    return {"name": name, "actual": actual, "operator": operator, "threshold": threshold,
            "status": state, "reason": reason}


def _rule(name, factors, period="daily"):
    states = {factor["status"] for factor in factors}
    if "failed" in states:
        status = "unmatched"
    elif "insufficient" in states:
        status = "insufficient"
    elif "unverified" in states:
        status = "unverified"
    else:
        status = "matched"
    return {"name": name, "period": period, "status": status, "factors": factors}


def _unknown(name, reason):
    return _factor(name, reason=reason)


def _latest(series, offset=1):
    if len(series) < offset:
        return None
    value = float(series.iloc[-offset])
    return value if isfinite(value) else None


def _b1_series(bars):
    frame = pd.DataFrame(bars, columns=["close", "high", "low"])
    close = frame["close"].astype(float)
    low = frame["low"].rolling(9).min()
    high = frame["high"].rolling(9).max()
    rsv = ((close - low) / (high - low).where(high != low) * 100).fillna(50)
    k = rsv.ewm(alpha=1 / 3, adjust=False).mean()
    d = k.ewm(alpha=1 / 3, adjust=False).mean()
    j_values = 3 * k - 2 * d
    dif = close.ewm(span=12, adjust=False).mean() - close.ewm(span=26, adjust=False).mean()
    return j_values.to_numpy(), dif.to_numpy(), close.rolling(20).mean().to_numpy()


def _b1_inputs(bars, lines, series=None):
    if not bars:
        return (None,) * 9
    j, dif, ma = series if series is not None else _b1_series(bars)
    i = len(bars) - 1
    line = lines[-1] if lines else {}
    return (float(j[i]) if i >= 8 else None, float(dif[i]) if i >= 25 else None,
            line.get("white"), line.get("yellow"), float(bars[i]["close"]),
            float(ma[i]) if i >= 19 else None, float(ma[i-1]) if i >= 20 else None,
            float(j[i-1]) if i >= 9 else None, float(j[i-2]) if i >= 10 else None)


def _b1_volume_factor(bars, threshold=2.40):
    window = bars[-30:]
    factor = _factor("高低量结构", operator=">=", threshold=threshold)
    volumes = [bar.get("volume") for bar in window]
    if len(volumes) < 30 or any(value is None or not isfinite(value) or value < 0 for value in volumes):
        return {**factor, "reason": "需要最近 30 根所选周期 K 线的有效成交量"}
    volumes.sort()
    high_avg = sum(volumes[-3:]) / 3
    low_avg = sum(volumes[:3]) / 3
    if low_avg == 0:
        return {**factor, "reason": "最低三笔平均量为零，无法计算量比"}
    return {
        **_factor("高低量结构", high_avg / low_avg, ">=", threshold),
        "top3_avg": high_avg,
        "low3_avg": low_avg,
        "window": 30,
    }


def _b1(inputs, volume_factor, name, j_threshold, period="daily"):
    j, dif, short, long, close, ma20, previous_ma20, _, _ = inputs
    factors = [
        _factor("KDJ J 值", j, "<", j_threshold),
        _factor("MACD DIF", dif, ">", 0),
        volume_factor,
        _factor("趋势确认（短线 > 长线）", short, ">", long),
        _factor("收盘在多空线上方", close, ">", long, disabled=period == "daily"),
        _factor("斜率过滤", disabled=True),
        _factor("MA20 向上", ma20, ">", previous_ma20),
    ]
    return _rule(name, factors, period)


def _red_brick_rule(bars, lines, change):
    latest = lines[-1] if lines else {}
    previous = lines[-2] if len(lines) >= 2 else {}
    current_start = latest.get("brick_previous")
    previous_start = previous.get("brick_previous")
    ready = current_start is not None and previous_start is not None
    reversal = None
    ratio = None
    transition = None
    heights = None
    if ready:
        previous_height = abs(previous["brick"] - previous_start)
        current_height = abs(latest["brick"] - current_start)
        reversal = int(previous["brick_direction"] < 0 and latest["brick_direction"] > 0)
        colors = {-1: "绿砖", 0: "平砖", 1: "红砖"}
        transition = (
            f'前一根{colors[previous["brick_direction"]]} {previous_start:.3f} → {previous["brick"]:.3f}'
            f' · 当日{colors[latest["brick_direction"]]} {current_start:.3f} → {latest["brick"]:.3f}'
        )
        if previous_height > 0:
            ratio = current_height / previous_height
        heights = f"当日砖高 {current_height:.3f} · 前一根砖高 {previous_height:.3f}"

    return _rule("形态红砖", [
        _factor("历史窗口", len(bars) if bars else None, ">=", 144),
        _factor("站上多空线", bars[-1]["close"] if bars else None, ">", latest.get("yellow")),
        _factor("砖形数据可用", len(lines) if ready else None, ">=", 3),
        {**_factor("砖型反转（绿转红）", reversal, ">=", 1), "evidence": transition},
        {**_factor("红砖强度", ratio, ">=", 2 / 3), "evidence": heights},
        _factor("K线涨幅约束（%）", change, "<=", 5),
    ])


def _rolling_average(values, end, window):
    start = end - window + 1
    if start < 0:
        return None
    selected = values[start:end + 1]
    if any(value is None or not isfinite(value) or value < 0 for value in selected):
        return None
    return sum(selected) / window


def _bottom_violent_k_rule(bars):
    """Evaluate the deterministic rules documented by volume_pillar_key_k.yaml."""
    # 67 bars let the oldest day in the 28-day trigger window have a complete
    # 40-day moving-volume history (67 - 28 == index 39).
    required = 67
    if len(bars) < required:
        return _rule("底部暴力K", [
            _factor("历史窗口", None, ">=", required),
            _factor("KDJ J 值", reason="需要至少 40 根日 K"),
            _factor("阳量／阴量比", reason="需要至少 40 根日 K"),
            _factor("28 日整理结构", reason="需要至少 40 根日 K"),
            _factor("28 日最大量为阳量", reason="需要至少 40 根日 K"),
            _factor("倍量柱或关键 K", reason="需要至少 40 根日 K"),
        ])

    closes = [float(bar["close"]) for bar in bars]
    opens = [float(bar["open"]) for bar in bars]
    highs = [float(bar["high"]) for bar in bars]
    lows = [float(bar["low"]) for bar in bars]
    volumes = [bar.get("volume") for bar in bars]

    frame = pd.DataFrame({"close": closes, "high": highs, "low": lows})
    low9 = frame["low"].rolling(9).min()
    high9 = frame["high"].rolling(9).max()
    rsv = ((frame["close"] - low9) / (high9 - low9).where(high9 != low9) * 100).fillna(50)
    k = rsv.ewm(alpha=1 / 3, adjust=False).mean()
    d = k.ewm(alpha=1 / 3, adjust=False).mean()
    j = _latest(3 * k - 2 * d)

    def real_positive(index):
        return index > 0 and closes[index] > opens[index] and closes[index] >= closes[index - 1]

    def real_negative(index):
        return index > 0 and closes[index] < opens[index] and closes[index] <= closes[index - 1]

    def volume_sum(window, predicate):
        start = len(bars) - window
        values = [volumes[index] for index in range(start, len(bars)) if predicate(index)]
        return None if any(value is None or not isfinite(value) or value < 0 for value in values) else sum(values)

    ratios = []
    ratio_evidence = []
    for window in (21, 14):
        positive = volume_sum(window, real_positive)
        negative = volume_sum(window, real_negative)
        ratio = positive / negative if positive is not None and negative not in (None, 0) else None
        ratios.append(ratio)
        ratio_evidence.append(f"{window}日 {ratio:.2f}" if ratio is not None else f"{window}日 无法计算")
    best_ratio = max((value for value in ratios if value is not None), default=None)

    recent28 = range(len(bars) - 28, len(bars))
    open_low, open_high = min(opens[index] for index in recent28), max(opens[index] for index in recent28)
    r85 = open_low + (open_high - open_low) * 0.85
    latest = len(bars) - 1
    high_volume_decline = (
        closes[latest] >= r85
        and volumes[latest] is not None and volumes[latest - 1] is not None
        and volumes[latest] > 1.15 * volumes[latest - 1]
        and closes[latest] < closes[latest - 1]
    )

    valid_volume_indices = [index for index in recent28 if volumes[index] is not None and isfinite(volumes[index])]
    max_index = max(valid_volume_indices, key=lambda index: volumes[index]) if len(valid_volume_indices) == 28 else None
    max_on_positive = int(real_positive(max_index)) if max_index is not None else None

    pillar_dates = []
    for index in recent28:
        average40 = _rolling_average(volumes, index, 40)
        if (index > 0 and average40 is not None and volumes[index] > 1.8 * volumes[index - 1]
                and closes[index] > opens[index] and volumes[index] > average40):
            pillar_dates.append(str(bars[index].get("date") or index))

    average40 = _rolling_average(volumes, latest, 40)
    close_low, close_high = min(closes[-40:]), max(closes[-40:])
    r55 = close_low + (close_high - close_low) * 0.55
    key_k = int(
        average40 is not None
        and closes[latest] > closes[latest - 1]
        and closes[latest] >= opens[latest]
        and volumes[latest] > 1.75 * average40
        and closes[latest] > r55
    )
    trigger = int(len(pillar_dates) >= 3 or key_k == 1)
    trigger_evidence = f"倍量阳柱 {len(pillar_dates)} 次"
    if pillar_dates:
        trigger_evidence += f"：{'、'.join(pillar_dates)}"
    trigger_evidence += f" · 关键K {'是' if key_k else '否'} · R55 {r55:.3f}"

    latest_volume_ratio = (
        volumes[-1] / volumes[-2]
        if volumes[-1] is not None and volumes[-2] not in (None, 0)
        else None
    )
    factors = [
        _factor("KDJ J 值", j, "<=", 13),
        {**_factor("阳量／阴量比", best_ratio, ">", 1.5), "evidence": " · ".join(ratio_evidence)},
        {**_factor("28 日整理结构", int(not high_volume_decline), ">=", 1),
         "evidence": f"当前收盘 {closes[-1]:.3f} · 85% 位 {r85:.3f} · 当日/前日量 "
                     + (f"{latest_volume_ratio:.2f}" if latest_volume_ratio is not None else "无法计算")},
        {**_factor("28 日最大量为阳量", max_on_positive, ">=", 1),
         "evidence": None if max_index is None else f"最大量日 {bars[max_index].get('date')} · 成交量 {volumes[max_index]:,.0f}"},
        {**_factor("倍量柱或关键 K", trigger, ">=", 1), "evidence": trigger_evidence},
    ]
    return _rule("底部暴力K", factors)


_SIGNAL_GROUPS = {
    "B1": ("规则B1", "规则B1宽松版"),
    "B2": ("规则B2",),
    "B3": ("规则B3",),
}


def _b2_rule(bars, inputs, change):
    j, _, short, long, _, _, _, previous_j, earlier_j = inputs
    turn = _factor("J拐头（昨日低点）")
    if j is not None and previous_j is not None and earlier_j is not None:
        turn.update(
            status="passed" if previous_j < earlier_j and j > previous_j else "failed",
            evidence=f"前两日 J {earlier_j:.2f} · 前一日 J {previous_j:.2f} · 当日 J {j:.2f}",
        )

    volume = _factor("量能放大")
    volumes = [bar.get("volume") for bar in bars[-5:]]
    if len(volumes) == 5 and all(value is not None and isfinite(value) and value >= 0 for value in volumes):
        average = sum(volumes) / 5
        if average > 0:
            volume = _factor("量能放大", volumes[-1], ">", average)
            volume["evidence"] = f"当日量 {volumes[-1]:,.0f} · 五根均量 {average:,.0f} · 比值 {volumes[-1] / average:.2f}"

    wick = _factor("上影线／实体", operator="<=", threshold=0.5)
    if bars:
        latest = bars[-1]
        upper = max(0, latest["high"] - max(latest["open"], latest["close"]))
        body = abs(latest["close"] - latest["open"])
        wick["evidence"] = f"上影线 {upper:.3f} · 实体 {body:.3f}"
        if body > 0:
            wick.update(_factor("上影线／实体", round(upper / body, 10), "<=", 0.5))
        else:
            wick.update(status="failed", reason="实体为零，不能通过上影线约束")

    return _rule("规则B2", [
        _factor("短线 > 长线", short, ">", long),
        turn,
        _factor("涨幅（%）", change, ">", 4),
        volume,
        wick,
    ])


def _b3_follow_through(bars, lines, anchor_index):
    latest = bars[-1]
    previous = bars[-2]
    anchor = bars[anchor_index]
    midpoint = (anchor["open"] + anchor["close"]) / 2
    line = lines[-1] if lines else {}
    return [
        _factor("B2 后最低价守住实体中点", min(bar["low"] for bar in bars[anchor_index + 1:]), ">=", midpoint),
        _factor("当日阳线", latest["close"], ">", latest["open"]),
        _factor("收盘高于前一日", latest["close"], ">", previous["close"]),
        _factor("收盘高于 B2 收盘", latest["close"], ">", anchor["close"]),
        _factor("白线 > 黄线", line.get("white"), ">", line.get("yellow")),
    ]


def _b3_rule(bars, lines):
    name = "规则B3"
    anchor_factor = _factor("前 1–2 根日 K 内的阳线 B2", operator=">=", threshold=1)
    uncertain = len(bars) < 3
    for index in range(len(bars) - 2, max(-1, len(bars) - 4), -1):
        bar = bars[index]
        change = bar.get("change_pct")
        if bar["close"] <= bar["open"] or (change is not None and change <= 4):
            continue
        history = bars[:index + 1]
        indicators = lines[:index + 1]
        b2 = _b2_rule(history, _b1_inputs(history, indicators), change)
        if b2["status"] == "matched":
            anchor_factor = {
                **_factor(anchor_factor["name"], 1, ">=", 1),
                "evidence": f'B2 {bar["date"]} · 收盘 {bar["close"]:.3f}',
            }
            factors = _b3_follow_through(bars, lines, index)
            already_matched = index == len(bars) - 3 and all(
                factor["status"] == "passed"
                for factor in _b3_follow_through(bars[:-1], lines[:-1], index)
            )
            first = _factor("同一 B2 首次接力", int(not already_matched), ">=", 1)
            b1_dates = []
            for end in range(max(1, index - 2), index + 1):
                earlier = bars[:end]
                b1 = _b1(_b1_inputs(earlier, lines[:end]), _b1_volume_factor(earlier), "规则B1", 13)
                if b1["status"] == "matched":
                    b1_dates.append(earlier[-1]["date"])
            reference = {
                **_factor("B2 前 3 根日 K 的标准 B1（参考）", disabled=True),
                "evidence": " / ".join(b1_dates) or "未检出标准 B1",
            }
            signal = {
                **_factor("B3 候选日与最低价（参考）", disabled=True),
                "evidence": f'{bars[-1]["date"]} · 最低 {bars[-1]["low"]:.3f}',
            }
            return _rule(name, [anchor_factor, *factors, first, reference, signal])
        uncertain |= b2["status"] == "insufficient"
    if not uncertain:
        anchor_factor = _factor(anchor_factor["name"], 0, ">=", 1)
    return _rule(name, [anchor_factor])


def _daily_signal_rules(bars, lines, change):
    inputs = _b1_inputs(bars, lines)
    volume_factor = _b1_volume_factor(bars)
    return {
        "规则B1": _b1(inputs, volume_factor, "规则B1", 13),
        "规则B1宽松版": _b1(inputs, volume_factor, "规则B1宽松版", 20),
        "规则B2": _b2_rule(bars, inputs, change),
        "规则B3": _b3_rule(bars, lines),
    }


def _signal_history(bars, lines, latest_rules, evaluate=_daily_signal_rules):
    pending = {
        name for name, rule in latest_rules.items()
        if any(factor["status"] == "unverified" for factor in rule["factors"])
    }
    groups = [
        {"id": key, "pending": [name for name in names if name in pending]}
        for key, names in _SIGNAL_GROUPS.items()
    ]
    enabled = {name for names in _SIGNAL_GROUPS.values() for name in names if name not in pending}
    markers = []
    if not enabled:
        return {"groups": groups, "markers": markers}

    for index, bar in enumerate(bars):
        if index == len(bars) - 1:
            rules = latest_rules
        else:
            change = bar.get("change_pct")
            rules = evaluate(bars[:index + 1], lines[:index + 1], change)
        for key, names in _SIGNAL_GROUPS.items():
            matched = [name for name in names if name in enabled and rules[name]["status"] == "matched"]
            if matched:
                markers.append({"date": bar["date"], "group": key, "rules": matched})
    return {"groups": groups, "markers": markers}


def _s1_markers(bars):
    """Experimental close-based S1 using a trailing window without round resets."""
    markers = []
    for index, bar in enumerate(bars):
        volume = bar.get("volume")
        if volume is None or not isfinite(volume) or bar["close"] >= bar["open"]:
            continue
        prior = [item.get("volume") for item in bars[max(0, index - 30):index]]
        if not prior or any(value is None or not isfinite(value) for value in prior):
            continue
        maximum = max(prior)
        if volume > maximum:
            markers.append({
                "date": bar["date"], "group": "S1", "rules": ["S1 最大量阴线"],
                "volume": volume, "prior_max_volume": maximum, "lookback": len(prior),
            })
    return markers


def _single_needle_rsv(bars, window):
    if len(bars) < window:
        return None
    recent = bars[-window:]
    low = min(bar["low"] for bar in recent)
    highest_close = max(bar["close"] for bar in recent)
    if highest_close <= low:
        return None
    return (recent[-1]["close"] - low) / (highest_close - low) * 100


def _single_needle_rule(bars):
    return _rule("单针", [
        _factor("短期 RSV（3 根）", _single_needle_rsv(bars, 3), "<", 30),
        _factor("长期 RSV（24 根）", _single_needle_rsv(bars, 24), ">=", 60),
    ])


def _tepu_breakout_factor(bars, change):
    ratio = None
    if len(bars) >= 6:
        volumes = [bar.get("volume") for bar in bars[-6:]]
        if all(value is not None and isfinite(value) and value >= 0 for value in volumes):
            prior_average = sum(volumes[:-1]) / 5
            if prior_average > 0:
                ratio = volumes[-1] / prior_average

    factor = _factor("放量突破平台（量比）", ratio, ">=", 1.20)
    if factor["status"] == "passed":
        factor.update(status="unverified", reason="量比已通过，平台突破与涨幅门槛待核实")
    if change is not None:
        factor["evidence"] = f"当日涨幅 {change:+.2f}%"
    return factor


def _weekly_b1(weekly, lines):
    return _b1(_b1_inputs(weekly, lines), _b1_volume_factor(weekly), "周线B1", 13, "weekly")


def evaluate_historical_rule(name, bars, lines, *, j_threshold=None, volume_ratio=None, touch_lines=(), b1_series=None):
    """Evaluate one rule on history truncated at its signal close."""
    if name == "规则B3":
        return _b3_rule(bars, lines)
    change = bars[-1].get("change_pct")
    if name == "规则B2":
        return _b2_rule(bars, _b1_inputs(bars, lines, b1_series), change)
    if name == "形态红砖":
        return _red_brick_rule(bars, lines, change)
    if name == "单针":
        return _single_needle_rule(bars)
    if name == "底部暴力K":
        return _bottom_violent_k_rule(bars)
    if name in {"规则B1", "规则B1宽松版", "周线B1"}:
        period = "weekly" if name == "周线B1" else "daily"
        if period == "weekly":
            bars = aggregate_bars(bars, period)
            lines = calculate_indicators(bars)
        default_j = 20 if name == "规则B1宽松版" else 13
        result = _b1(
            _b1_inputs(bars, lines, b1_series), _b1_volume_factor(bars, 2.4 if volume_ratio is None else volume_ratio),
            name, default_j if j_threshold is None else j_threshold, period,
        )
        if not touch_lines:
            return result
        factors = result["factors"]
        for key, label in touch_lines:
            level = lines[-1].get(key)
            hit = int(bars[-1]["low"] <= level <= bars[-1]["high"]) if level is not None else None
            factors.append(_factor(label, hit, ">=", 1))
        return _rule(name, factors, period)
    return _daily_signal_rules(bars, lines, change)[name]


class StockDiagnosisService:
    def __init__(self, observations=None):
        self.observations = observations or WatchlistObservationService()

    def detail(self, code, period, as_of=None, *, include_signals=True, include_market=False):
        detail = self.observations.detail(code, "daily", as_of=as_of)
        if include_market and detail.get("date") and detail.get("close") is not None:
            from src.services.rule_screening_service import market_snapshot, _result_market_fields

            identity = self.observations.identity(code)
            if identity[:2] in {"sh", "sz", "bj"}:
                quotes = market_snapshot(self.observations.db, None, detail["date"])
                fields = _result_market_fields(quotes.get(identity[2:], {}), detail)
                for key in ("amount", "total_mv", "circ_mv", "turnover_rate"):
                    detail[key] = fields.get(key)
        return self.diagnose_bars(detail, period, include_signals=include_signals)

    @staticmethod
    def diagnose_bars(detail, period, *, include_signals=True):
        detail = dict(detail)
        daily = detail["bars"]
        lines = detail["indicators"]
        weekly = aggregate_bars(daily, "weekly")
        line = lines[-1] if lines else {}
        change = detail["change"]
        short, long = line.get("white"), line.get("yellow")
        signal_rules = _daily_signal_rules(daily, lines, change)
        weekly_lines = calculate_indicators(weekly)
        rules = [
            _rule("MACD底部共振", [_unknown("策略条件", "原站当前未展示逐项规则")]),
            _red_brick_rule(daily, lines, change),
            _bottom_violent_k_rule(daily),
            signal_rules["规则B1"],
            _weekly_b1(weekly, weekly_lines),
            signal_rules["规则B1宽松版"],
            signal_rules["规则B2"],
            signal_rules["规则B3"],
            _rule("规则Tepu", [
                _tepu_breakout_factor(daily, change),
                _factor("平台整理时长（根日 K）", operator=">=", threshold=10,
                        reason="按交易日 K 线计，平台起算点待核实"),
                _unknown("突破短压", "短压计算与比较方式待核实"),
                _factor("趋势确认", short, ">", long),
            ]),
            _single_needle_rule(daily),
        ]
        if period != "daily":
            bars = weekly if period == "weekly" else aggregate_bars(daily, period)
            detail.update(bars=bars, indicators=weekly_lines if period == "weekly" else calculate_indicators(bars))
        signals = _signal_history(daily, lines, signal_rules) if period == "daily" and include_signals else None
        if signals is not None:
            signals["groups"].insert(0, {"id": "S1", "pending": []})
            signals["markers"].extend(_s1_markers(daily))
            signals["markers"].sort(key=lambda marker: marker["date"])
        return {**detail, "period": period, "rules": rules, "signals": signals}
