"""Replay independent long-only positions with dated, auditable exit fills."""
import hashlib
import json
import operator
from collections import Counter
from dataclasses import dataclass, field
from math import isfinite, prod

import pandas as pd
from sqlalchemy import select

from data_provider.base import _is_etf_code
from src.core.trading_calendar import get_market_for_stock, unobserved_sessions
from src.services.index_board_service import IndexBoardService
from src.services.rule_screening_service import RULE_NAMES
from src.services.stock_diagnosis_service import _s1_markers, evaluate_historical_rule
from src.services.watchlist_observation_service import WatchlistObservationService

from src.storage import StockDaily
from src.services.etf_adjustments import account_trade

PENDING_RULES = {"macd_bottom": "MACD底部共振", "violent_k": "底部暴力K", "tepu": "Tepu"}
LINES = {"white", "yellow", "ma10", "ma20", "ma60"}
INDICATORS = {
    "close": "收盘价", "open": "开盘价", "white": "白线", "yellow": "黄线",
    "ma10": "MA10", "ma20": "MA20", "ma60": "MA60", "dif": "MACD DIF",
    "dea": "MACD DEA", "hist": "MACD 柱", "k": "KDJ K", "d": "KDJ D", "j": "KDJ J",
    "volume_ratio": "成交量 / 昨日成交量", "change_pct": "涨跌幅 (%)", "bull_streak": "连续阳线数",
}
COMPARATORS = {"gt": operator.gt, "lt": operator.lt, "gte": operator.ge, "lte": operator.le}


def _combine(values, mode):
    """Three-valued AND/OR so missing observations remain distinguishable."""
    values = list(values)
    decisive = mode == "any"
    if decisive in values:
        return decisive
    return None if None in values else not decisive


def _number(value):
    return float(value) if value is not None and isfinite(value) else None


def _daily_metrics(bars, ma_periods=()):
    frame = pd.DataFrame(bars)
    close = frame["close"]
    dif = close.ewm(span=12, adjust=False).mean() - close.ewm(span=26, adjust=False).mean()
    dea = dif.ewm(span=9, adjust=False).mean()
    low, high = frame["low"].rolling(9).min(), frame["high"].rolling(9).max()
    rsv = ((close - low) / (high - low).where(high != low) * 100).fillna(50)
    k = rsv.ewm(alpha=1 / 3, adjust=False).mean()
    d = k.ewm(alpha=1 / 3, adjust=False).mean()
    volume = pd.to_numeric(frame.get("volume", pd.Series(index=frame.index, dtype=float)), errors="coerce")
    streak = 0
    metrics = []
    for i, bar in enumerate(bars):
        streak = streak + 1 if bar["close"] > bar["open"] else 0
        previous_volume = volume.iloc[i - 1] if i else None
        metrics.append({
            "price_scale": bar.get("price_scale", 1.),
            "close": bar["close"], "open": bar["open"], "change_pct": _number(bar.get("change_pct")),
            "bull_streak": streak,
            "volume_ratio": _number(volume.iloc[i] / previous_volume) if previous_volume and previous_volume > 0 else None,
            "dif": float(dif.iloc[i]) if i >= 25 else None, "dea": float(dea.iloc[i]) if i >= 33 else None,
            "hist": float(2 * (dif.iloc[i] - dea.iloc[i])) if i >= 33 else None,
            "k": float(k.iloc[i]) if i >= 8 else None, "d": float(d.iloc[i]) if i >= 8 else None,
            "j": float(3 * k.iloc[i] - 2 * d.iloc[i]) if i >= 8 else None,
        })
    for n in {10, 20, 60, *ma_periods}:
        for row, value in zip(metrics, close.rolling(n).mean()):
            row[f"ma{n}"] = _number(value)
    return metrics


def _indicator_match(condition, metrics, i):
    def values(row):
        # Express absolute thresholds in the trading units of the signal day.
        def at_signal_day(key):
            if not isinstance(key, str):
                return key
            value = row[key]
            if key in {"open", "close", "white", "yellow", "dif", "dea", "hist"} or key.startswith("ma"):
                return value / metrics[i].get("price_scale", 1.) if value is not None else None
            return value
        return at_signal_day(condition.key), at_signal_day(condition.value)

    left, right = values(metrics[i])
    if left is None or right is None:
        return None
    if condition.operator in COMPARATORS:
        return COMPARATORS[condition.operator](left, right)
    if i == 0:
        return None
    previous, reference = values(metrics[i - 1])
    if previous is None or reference is None:
        return None
    if condition.operator == "cross_up":
        return previous <= reference and left > right
    return previous >= reference and left < right


@dataclass
class Position:
    signal_date: str
    entry_date: str
    entry_price: float
    index: int
    remaining: float = 1.0
    proceeds: float = 0.0
    peak: float = 0.0
    target_index: int = 0
    reductions_done: set = field(default_factory=set)
    fills: list = field(default_factory=list)

    def sell(self, day, price, portion, reason):
        sold = min(self.remaining, portion)
        self.remaining = max(0.0, self.remaining - sold)
        if self.remaining < 1e-10:
            sold += self.remaining
            self.remaining = 0.0
        self.proceeds += price * sold
        self.fills.append({"date": day, "price": price, "portion": sold * 100, "reason": reason})

    def report(self, fee, mark, bars=None, end=None):
        if bars and "price_scale" in bars[self.index]:
            result = account_trade(bars, self.index, end, self.entry_price, self.fills, fee, fee, mark, fee)
            result.pop("exit_price")
            return dict(result, signal_date=self.signal_date, entry_date=self.entry_date,
                        remaining_pct=self.remaining * 100)
        cost = self.entry_price * (1 + fee)
        realized = (self.proceeds * (1 - fee) - (1 - self.remaining) * cost) / cost * 100
        return {
            "signal_date": self.signal_date, "entry_date": self.entry_date, "entry_price": self.entry_price,
            "fills": [{**fill, "return_pct": ((fill["price"] * (1 - fee)) / cost - 1) * 100}
                      for fill in self.fills],
            "remaining_pct": self.remaining * 100, "return_pct": realized,
            "marked_return_pct": ((self.proceeds + self.remaining * mark) * (1 - fee) / cost - 1) * 100,
        }


def _threshold_fill(bar, level, trigger, upward=False):
    if trigger == "close":
        reached = bar["close"] >= level if upward else bar["close"] <= level
        return bar["close"] if reached else None
    if upward:
        return max(bar["open"], level) if bar["high"] >= level else None
    return min(bar["open"], level) if bar["low"] <= level else None


def _line_level(settings, kind, values):
    key = f"ma{settings.ma_period}" if kind == "ma" else kind
    value = values.get(key)
    return value * (1 - settings.below / 100) if value is not None else None


def _grouped(items, group_joins):
    groups = {}
    for index, group, fill in items:
        groups.setdefault(("group", group) if group else ("single", index), []).append((index, fill))
    for (kind, key), entries in groups.items():
        join = group_joins.get(key, "all") if kind == "group" else "any"
        yield join, entries


def _reduce(position, config, bar, previous, metrics, line_values, s1, *, after_profit, phase):
    candidates = []
    # Reduce once per configured rule per position.
    for index, rule in enumerate(config.reductions):
        if index in position.reductions_done or rule.after_profit != after_profit:
            continue
        kind = rule.kind
        fill = bar["close"]
        if kind == "didi":
            matched = previous is not None and bar["close"] < previous["low"]
        elif kind == "s1":
            matched = s1
        elif kind == "brick_green":
            matched = metrics.get("brick_direction") == -1 and metrics.get("previous_brick_direction") == 1
        elif kind in LINES or kind == "ma":
            level = _line_level(rule, kind, line_values)
            fill = _threshold_fill(bar, level, config.trigger) if level is not None else None
            matched = fill is not None
        elif kind == "profit_to_loss":
            matched = position.peak > position.entry_price and bar["close"] < position.entry_price
        else:
            matched = bar["close"] <= position.peak * (1 - rule.drawdown / 100)
        candidates.append((index, rule.group, fill if matched else None))
    groups = list(_grouped(candidates, config.reduction_groups))
    active = [entries for join, entries in groups
              if _combine((fill is not None for _, fill in entries), join)]
    if not active or (config.reduction_join == "all" and len(active) != len(groups)):
        return
    fills = [(index, fill) for entries in active for index, fill in entries if fill is not None]
    for index, fill in sorted(fills, key=lambda item: config.reductions[item[0]].portion < 100):
        rule = config.reductions[index]
        if position.remaining:
            position.sell(bar["date"], fill, rule.portion / 100, f"{phase}:{rule.kind}")
            position.reductions_done.add(index)


def _exit(position, config, bars, metrics, s1_dates, i, *, deadline=None, force_close=None):
    bar = bars[i]
    previous = bars[i - 1] if i else None
    line_values = metrics[i - 1] if config.trigger == "touch" and previous is not None else (
        metrics[i] if config.trigger == "close" else {})
    levels = []
    if config.stop_loss is not None:
        levels.append((-1, config.stop_loss_group, position.entry_price * (1 - config.stop_loss / 100)))
    for index, stop in enumerate(config.stop_lines):
        levels.append((index, stop.group, _line_level(stop, stop.line, line_values)))
    effective = []
    for join, entries in _grouped(levels, config.stop_groups):
        available = [level for _, level in entries if level is not None]
        effective.append((max if join == "any" else min)(available) if available and (
            join == "any" or len(available) == len(entries)) else None)
    available = [level for level in effective if level is not None]
    if available and (config.stop_join == "any" or len(available) == len(effective)):
        level = (max if config.stop_join == "any" else min)(available)
        fill = _threshold_fill(bar, level, config.trigger)
        if fill is not None:
            position.sell(bar["date"], fill, 1, "stop_loss")
            return
    _reduce(position, config, bar, previous, metrics[i], line_values, bar["date"] in s1_dates,
            after_profit=False, phase="all")
    already_taken = position.target_index > 0
    if already_taken and position.remaining:
        _reduce(position, config, bar, previous, metrics[i], line_values, bar["date"] in s1_dates,
                after_profit=True, phase="after_profit")
    while position.remaining and position.target_index < len(config.take_profit):
        target = config.take_profit[position.target_index]
        level = position.entry_price + position.entry_price * target.gain / 100
        fill = _threshold_fill(bar, level, config.trigger, upward=True)
        if fill is None:
            break
        position.target_index += 1
        position.sell(bar["date"], fill, target.portion / 100, f"take_profit:{position.target_index}")
    if (not already_taken and position.target_index and position.remaining
            and (config.trigger == "close" or bar["close"] < bar["open"])):
        _reduce(position, config, bar, previous, metrics[i], line_values, bar["date"] in s1_dates,
                after_profit=True, phase="after_profit")
    limit = config.max_hold if deadline is None else deadline
    close_end = config.force_close if force_close is None else force_close
    if position.remaining and limit is not None and i - position.index + 1 >= limit:
        position.sell(bar["date"], bar["close"], 1, "max_hold")
    if position.remaining and i == len(bars) - 1 and close_end:
        position.sell(bar["date"], bar["close"], 1, "end")
    position.peak = max(position.peak, bar["close"])


def match_groups(config, bars, lines, metrics, i):
    rule_matches = {}

    def match(condition):
        if condition.kind == "indicator":
            return _indicator_match(condition, metrics, i)
        params = condition.parameters
        settings = {} if params is None else {
            "j_threshold": params.j, "volume_ratio": params.volume_ratio,
            "touch_lines": tuple((key, label) for key, label, enabled in (
                ("white", "打到白线", params.touch_white), ("yellow", "打到黄线", params.touch_yellow)
            ) if enabled),
        }
        cache_key = (condition.key, tuple(settings.items()))
        if cache_key not in rule_matches:
            result = evaluate_historical_rule(RULE_NAMES[condition.key], bars[:i + 1], lines[:i + 1], **settings)
            rule_matches[cache_key] = None if any(factor["status"] == "insufficient"
                for factor in result["factors"]) else {"matched": True, "unmatched": False}.get(result["status"])
        return rule_matches[cache_key]

    return _combine((_combine((match(item) for item in group.conditions), group.join)
                       for group in config.entry_groups), config.entry_join)


class HistoricalBacktestService:
    def __init__(self, db=None, observations=None):
        self.db = db
        self.observations = observations or WatchlistObservationService(db)

    def candidates(self, day, min_price, max_price, min_change, max_change, sort, descending, limit):
        with self.db.get_session() as session:
            rows = session.scalars(select(StockDaily).where(StockDaily.date == day).order_by(
                StockDaily.updated_at, StockDaily.id))
            rows = {row.canonical_id or self.observations.identity(row.code): row for row in rows}
            matches = []
            for row in rows.values():
                if _is_etf_code(row.code) or get_market_for_stock(row.code) != "cn":
                    continue
                price, change, amount = map(_number, (row.close, row.pct_chg, row.amount))
                if price is None or price <= 0:
                    continue
                ranges = ((price, min_price, max_price), (change, min_change, max_change))
                if any((low is not None and (value is None or value < low))
                       or (high is not None and (value is None or value > high)) for value, low, high in ranges):
                    continue
                matches.append({"code": row.code, "price": price, "change": change, "amount": amount})
        matches.sort(key=lambda row: (row[sort] is None, (row[sort] or 0) * (-1 if descending else 1), row["code"]))
        return {"date": day, "coverage": len(rows), "matched": len(matches), "candidates": matches[:limit]}

    def run(self, config):
        market_days = None
        if config.market != "any":
            board = IndexBoardService(self.db).read("amv", window="all", as_of=config.end)
            market_days = {bar["date"]: bar["regime"] for bar in board["data"]}
        return {"simulation_version": 1, "market_data_revision": (
            hashlib.sha256(json.dumps(market_days, sort_keys=True).encode()).hexdigest()
            if market_days is not None else None
        ), "symbols": [self._symbol(code, config, market_days) for code in config.codes]}

    def _symbol(self, code, config, market_days):
        detail = self.observations.detail(code, "daily", as_of=config.end)
        pairs = [(bar, line) for bar, line in zip(detail["bars"], detail["indicators"])
                 if bar["date"] <= config.end.isoformat()]
        bars = [bar for bar, _ in pairs]
        lines = [line for _, line in pairs]
        start, end = config.start.isoformat(), config.end.isoformat()
        observed = {bar["date"] for bar in bars if start <= bar["date"] <= end}
        missing = unobserved_sessions(get_market_for_stock(code) or "cn", config.start, config.end, observed)
        fingerprint = hashlib.sha256(json.dumps(bars, sort_keys=True).encode()).hexdigest()
        if not observed:
            return {"code": code, "first_available": None, "last_available": None, "missing_dates": missing,
                    "data_revision": fingerprint, "trade_count": 0, "trades": [], "open_position": None,
                    "win_rate": None, "return_pct": None, "worst_trade_pct": None, "best_trade_pct": None,
                    "reasons": {}, "insufficient": 0, "market_unknown": 0, "unfilled_signals": 0, "signal_dates": [],
                    "bars": [], "indicators": []}

        ma_periods = {stop.ma_period for stop in config.stop_lines if stop.line == "ma"}
        ma_periods.update(rule.ma_period for rule in config.reductions if rule.kind == "ma")
        metrics = _daily_metrics(bars, ma_periods)
        for i, point in enumerate(lines):
            metrics[i].update(point)
            metrics[i]["previous_brick_direction"] = lines[i - 1]["brick_direction"] if i else None
        s1_dates = {marker["date"] for marker in _s1_markers(bars)} if any(
            rule.kind == "s1" for rule in config.reductions) else set()
        trades, position, pending = [], None, None
        signal_dates = []
        insufficient = market_unknown = unfilled = 0
        fee = config.fee_bps / 10_000

        for i, bar in enumerate(bars):
            day = bar["date"]
            if day < start:
                continue
            if pending:
                if config.force_close and i == len(bars) - 1:
                    unfilled += 1
                else:
                    position = Position(pending, day, bar["open"], i, peak=bar["open"])
                pending = None
            was_holding = position is not None
            if position and position.index < i:
                _exit(position, config, bars, metrics, s1_dates, i)
                if not position.remaining:
                    trades.append(position.report(fee, bar["close"], bars, i))
                    position = None
            if market_days is not None:
                regime = market_days.get(day)
                if regime is None:
                    market_unknown += 1
                    continue
                if regime != (1 if config.market == "bull" else 0):
                    continue
            signal = match_groups(config, bars, lines, metrics, i)
            if signal is None:
                insufficient += 1
            if not signal:
                continue
            signal_dates.append(day)
            if position or (was_holding and config.entry == "close"):
                continue
            if config.entry == "next_open":
                if i == len(bars) - 1:
                    unfilled += 1
                else:
                    pending = day
            else:
                if i == len(bars) - 1 and config.force_close:
                    unfilled += 1
                else:
                    position = Position(day, day, bar["close"], i, peak=bar["close"])
        returns = [trade["return_pct"] for trade in trades]
        return {
            "code": code, "first_available": min(observed), "last_available": max(observed),
            "missing_dates": missing, "data_revision": fingerprint, "trade_count": len(returns),
            "trades": trades, "open_position": position.report(fee, bars[-1]["close"], bars, len(bars) - 1) if position else None,
            "win_rate": 100 * sum(value > 0 for value in returns) / len(returns) if returns else None,
            "return_pct": (prod(1 + value / 100 for value in returns) - 1) * 100 if returns else None,
            "worst_trade_pct": min(returns) if returns else None, "best_trade_pct": max(returns) if returns else None,
            "reasons": dict(Counter(fill["reason"] for trade in trades for fill in trade["fills"])),
            "insufficient": insufficient, "market_unknown": market_unknown, "unfilled_signals": unfilled,
            "signal_dates": signal_dates,
            "bars": [bar for bar in bars if bar["date"] in observed],
            "indicators": [point for point in lines if point["date"] in observed],
        }
