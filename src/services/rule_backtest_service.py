"""Single-symbol, long-only event replay over completed local candles."""
from data_provider.base import _is_etf_code
from src.services.etf_adjustments import account_trade
from src.services.historical_backtest_service import Position, _exit, _daily_metrics, match_groups
from src.core.trading_calendar import get_market_for_stock, unobserved_sessions
from src.services.index_board_service import IndexBoardService
from src.services.rule_screening_service import RULE_NAMES
from src.services.stock_diagnosis_service import _s1_markers, evaluate_historical_rule
from src.services.watchlist_observation_service import WatchlistObservationService


def market_labels(db, end):
    board = IndexBoardService(db).read("amv", window="all", as_of=end)
    return {row["date"]: {1: "bull", 0: "bear"}.get(row.get("regime"), "unknown")
            for row in board["data"]}


class RuleBacktestService:
    def __init__(self, observations=None):
        self.observations = observations or WatchlistObservationService()

    def run(self, *, code, rule, start, end, hold_days, fee_bps, market="any", include_bars=False,
            plan=None, costs=None, strategy=None):
        detail = self.observations.detail(code, "daily", as_of=end)
        cutoff = end.isoformat()
        bars = [bar for bar in detail["bars"] if bar["date"] <= cutoff]
        lines = detail["indicators"][:len(bars)]
        allowed = None
        if market != "any":
            labels = market_labels(self.observations.db, end)
            allowed = {day for day, label in labels.items() if label == market}
        market = get_market_for_stock(code)
        observed = {bar["date"] for bar in bars}
        missing = unobserved_sessions(market, start, end, observed) if market else None
        limit = len(bars) + 1 if getattr(strategy, "unlimited", False) else hold_days
        result = replay(bars, code, rule, start, end, limit, fee_bps, missing,
                        signals(bars, lines, rule, start, allowed, strategy=strategy), plan, costs,
                        exit_context(bars, lines, [plan] if plan else []), getattr(strategy, "entry", "next_open"))
        result["grouped"] = bool(strategy and strategy.entry_groups)
        if include_bars:
            first = next((i for i, bar in enumerate(bars) if bar["date"] >= start.isoformat()), len(bars))
            result["bars"] = bars[max(0, first - 60):]
            result["indicators"] = lines[max(0, first - 60):]
        return result


def signals(bars, lines, rule, start, allowed=None, strategy=None, **kwargs):
    grouped = strategy and strategy.entry_groups
    if grouped and bars:
        metrics = _daily_metrics(bars)
        for point, line in zip(metrics, lines):
            point.update(line)
    first_day = start.isoformat()
    for index, signal in enumerate(bars):
        day = signal["date"]
        if day < first_day or (allowed is not None and day not in allowed):
            continue
        if grouped:
            hit = match_groups(strategy, bars, lines, metrics, index)
            yield index, {None: "insufficient", False: "unmatched", True: "matched"}[hit]
            continue
        result = evaluate_historical_rule(RULE_NAMES[rule], bars[:index + 1], lines[:index + 1], **kwargs)
        yield index, result["status"]


def exit_context(bars, lines, plans):
    periods = {r.ma_period for plan in plans for r in plan.stop_lines if r.line == "ma"}
    periods.update(r.ma_period for plan in plans for r in plan.reductions if r.kind == "ma")
    if not plans or not bars:
        return [], set()
    metrics = []
    sums = [0.0]
    for i, bar in enumerate(bars):
        sums.append(sums[-1] + bar["close"])
        point = dict(lines[i])
        point["previous_brick_direction"] = lines[i-1].get("brick_direction") if i else None
        for n in periods | {10, 20, 60}:
            point[f"ma{n}"] = (sums[-1] - sums[-1-n]) / n if i+1 >= n else None
        metrics.append(point)
    s1 = any(r.kind == "s1" for plan in plans for r in plan.reductions)
    return metrics, {m["date"] for m in _s1_markers(bars)} if s1 else set()


def _blocked(bars, i, buy):
    bar = bars[i]
    if bar.get("volume") == 0:
        return True
    if i == 0 or bar["high"] != bar["low"]:
        return False
    # Daily bars cannot establish queue priority. Reject adverse one-price sessions.
    previous = bars[i-1]["close"]
    return bar["open"] > previous if buy else bar["open"] < previous


def _simulate(bars, entry, signal, days, plan, costs, context, fee, sell_fee, at_close=False):
    conservative = costs is None or costs.conservative
    slip = costs.slip_bps / 10000 if costs else 0
    price = bars[entry]["close" if at_close else "open"] * (1 + slip)
    pos = Position(signal, bars[entry]["date"], price, entry, peak=price)
    blocked = 0
    if conservative:
        pos.peak = max(price, bars[entry]["close"])
    pending = []
    for i in range(entry + int(conservative or at_close), len(bars)):
        bar = bars[i]
        locked = conservative and _blocked(bars, i, False)
        if locked:
            blocked += 1
        elif pending:
            for fill in pending:
                pos.sell(bar["date"], bar["open"], fill["portion"] / 100, fill["reason"])
            pending.clear()
        if locked and pending:
            continue
        if pos.remaining:
            before = len(pos.fills)
            if i >= entry + days:
                pos.sell(bar["date"], bar["open"], 1, "max_hold")
            elif plan is not None:
                _exit(pos, plan, bars, *context, i, deadline=days, force_close=bool(costs and costs.force_close))
            elif i == entry + days - 1:
                pos.sell(bar["date"], bar["close"], 1, "max_hold")
            elif costs and costs.force_close and i == len(bars)-1:
                pos.sell(bar["date"], bar["close"], 1, "end")
            if locked:
                pending = pos.fills[before:]
                del pos.fills[before:]
                for fill in pending:
                    pos.remaining += fill["portion"] / 100
                    pos.proceeds -= fill["price"] * fill["portion"] / 100
                continue
        if not pos.remaining:
            for fill in pos.fills:
                fill["price"] *= 1 - slip
            proceeds = sum(f["price"] * f["portion"] / 100 for f in pos.fills)
            net = proceeds * (1 - sell_fee) / (price * (1 + fee)) - 1
            return i, price, proceeds, net, pos.fills, blocked
    return None, price, 0, 0, pos.fills, blocked


def replay(bars, code, rule, start, end, hold_days, fee_bps, missing, events, plan=None, costs=None, context=None, timing="next_open"):
    fee = fee_bps / 10_000
    sell_fee = fee if not costs or costs.sell_bps is None else costs.sell_bps / 10000
    if costs and not _is_etf_code(code):
        sell_fee += costs.tax_bps / 10000
    blocked_entries = blocked_exits = 0
    trades = []
    evaluated = insufficient = incomplete = overlap = 0
    at_close = timing == "close"
    open_position = None
    signal_dates = []
    last_exit = -1
    equity = peak = 1.0
    drawdown = 0.0

    for index, status in events:
        signal = bars[index]
        if status in {"insufficient", "unverified"}:
            insufficient += 1
            continue
        evaluated += 1
        if status != "matched":
            continue
        signal_dates.append(signal["date"])
        entry_index = index if at_close else index + 1
        exit_index = index + hold_days
        if entry_index <= last_exit:
            overlap += 1
            continue
        if entry_index >= len(bars):
            incomplete += 1
            continue
        entry = bars[entry_index]
        if plan is None and costs is None and not at_close:
            if exit_index >= len(bars):
                incomplete += 1
                continue
            price, proceeds = entry["open"], bars[exit_index]["close"]
            net = proceeds * (1 - fee) / (price * (1 + fee)) - 1
            fills = [{"date": bars[exit_index]["date"], "price": proceeds, "portion": 100, "reason": "max_hold"}]
        else:
            if (costs is None or costs.conservative) and _blocked(bars, entry_index, True):
                blocked_entries += 1
                continue
            exit_index, price, proceeds, net, fills, blocked = _simulate(
                bars, entry_index, signal["date"], hold_days, plan, costs, context, fee, sell_fee, at_close)
            blocked_exits += blocked
            if exit_index is None:
                incomplete += 1
                sold = sum(fill["portion"] for fill in fills)
                slip = costs.slip_bps / 10000 if costs else 0
                marked = sum(f["portion"] * f["price"] for f in fills) + (100 - sold) * bars[-1]["close"]
                open_position = {
                    "entry_date": entry["date"], "remaining_pct": 100 - sold,
                    "marked_return_pct": marked * (1 - slip) * (1 - sell_fee) / (price * (1 + fee)) - 100,
                }
                if "price_scale" in entry:
                    executed = [dict(f, price=f["price"] * (1 - slip)) for f in fills]
                    result = account_trade(bars, entry_index, len(bars) - 1, price, executed,
                                           fee, sell_fee, bars[-1]["close"] * (1 - slip), sell_fee)
                    open_position["marked_return_pct"] = result["marked_return_pct"]
                last_exit = len(bars)
                continue
        exit_bar = bars[exit_index]
        if "price_scale" in entry:
            result = account_trade(bars, entry_index, exit_index, price, fills, fee, sell_fee, exit_bar["close"])
            price, proceeds = result["entry_price"], result["exit_price"]
            fills, net = result["fills"], result["return_pct"] / 100
        equity *= 1 + net
        peak = max(peak, equity)
        drawdown = max(drawdown, 1 - equity / peak)
        trades.append({
            "signal_date": signal["date"], "entry_date": entry["date"], "entry_price": price,
            "exit_date": exit_bar["date"], "exit_price": proceeds, "fills": fills, "days": exit_index - entry_index + 1, "return_pct": net * 100,
        })
        last_exit = exit_index

    return {
        "code": code, "rule": rule, "start": start, "end": end,
        "open_position": open_position, "missing_dates": missing, "signal_dates": signal_dates,
        "first_available": bars[0]["date"] if bars else None,
        "last_available": bars[-1]["date"] if bars else None,
        "blocked_entries": blocked_entries, "blocked_exits": blocked_exits,
        "evaluated": evaluated, "insufficient": insufficient,
        "incomplete_signals": incomplete, "overlap_signals": overlap,
        "trade_count": len(trades), "return_pct": (equity - 1) * 100 if trades else None,
        "win_rate": 100 * sum(trade["return_pct"] > 0 for trade in trades) / len(trades) if trades else None,
        "closed_drawdown_pct": drawdown * 100 if trades else None, "trades": trades,
    }
