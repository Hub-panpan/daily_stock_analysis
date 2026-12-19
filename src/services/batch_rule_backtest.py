"""Read-only batch research over the local daily ledger."""
from collections import Counter, defaultdict
from statistics import median

from sqlalchemy import select

from data_provider.base import _is_etf_code
from src.services.rule_backtest_service import exit_context, market_labels, replay, signals
from src.services.stock_diagnosis_service import _b1_series
from src.services.stock_list_parser import parse_analysis_target, ParseStatus
from src.services.watchlist_observation_service import WatchlistObservationService
from src.storage import StockDaily


def universe(db, scope, codes, end):
    if scope in {"stock", "etf"}:
        with db.get_session() as session:
            codes = session.scalars(select(StockDaily.code).where(
                StockDaily.date <= end).distinct().order_by(StockDaily.code)).all()
    unique = {}
    for code in codes:
        parsed = parse_analysis_target(code)
        if scope in {"stock", "etf"}:
            if parsed.asset_type != ParseStatus.STOCK or parsed.exchange not in {"SH", "SZ", "BJ"}:
                continue
            if _is_etf_code(code) != (scope == "etf"):
                continue
        unique.setdefault(parsed.canonical_id or code.upper(), code)
    return list(unique.values())


def summarize(values):
    wins = [v for v in values if v > 0]
    losses = [v for v in values if v < 0]
    return dict(count=len(values), win_rate=100 * len(wins) / len(values) if values else None,
                mean=sum(values) / len(values) if values else None,
                median=median(values) if values else None,
                best=max(values, default=None), worst=min(values, default=None),
                payoff=(sum(wins) / len(wins)) / (-sum(losses) / len(losses)) if wins and losses else None)


def run_batch(db, request, codes, progress):
    observations = WatchlistObservationService(db)
    selected = universe(db, request.scope, codes, request.end)
    labels = market_labels(db, request.end)
    allowed = None if request.market == "any" else {day for day, label in labels.items() if label == request.market}
    strategy = getattr(request, "strategy", None)
    plans = getattr(request, "plans", []) or [None]
    costs = getattr(request, "costs", None)
    groups = {(rule, days, idx): defaultdict(list) for rule in request.rules
              for days in request.periods for idx in range(len(plans))}
    reasons = defaultdict(Counter)
    totals = defaultdict(Counter)
    rankings = {key: [] for key in groups}
    markets = {key: defaultdict(list) for key in groups}
    skipped = []
    for number, code in enumerate(selected, 1):
        if number == 1 or number % 10 == 0 or number == len(selected):
            progress(10 + 85 * (number - 1) // len(selected), f"回测 {number}/{len(selected)} · {code}")
        detail = observations.detail(code, "daily", as_of=request.end)
        bars = detail["bars"]
        if not bars or bars[-1]["date"] < request.start.isoformat():
            skipped.append(code)
            continue
        context = exit_context(bars, detail["indicators"], [p for p in plans if p])
        cached_rules = {"b1", "b1_loose", "b2"}
        series = _b1_series(bars) if cached_rules.intersection(request.rules) else None
        for rule in dict.fromkeys(request.rules):
            options = {"b1_series": series} if rule in cached_rules else {}
            events = list(signals(bars, detail["indicators"], rule, request.start, allowed, strategy=strategy, **options))
            for key in groups:
                if key[0] != rule:
                    continue
                _, days, idx = key
                limit = len(bars) + 1 if getattr(strategy, "unlimited", False) else days
                result = replay(bars, code, rule, request.start, request.end, limit, request.fee_bps, None, events,
                                plans[idx], costs, context, getattr(strategy, "entry", "next_open"))
                totals[key]["signals"] += len(result["signal_dates"])
                totals[key]["matched_symbols"] += bool(result["signal_dates"])
                for field in ("insufficient", "blocked_entries", "blocked_exits", "incomplete_signals"):
                    totals[key][field] += result[field]
                trades = result["trades"]
                if trades:
                    stats = summarize([trade["return_pct"] for trade in trades])
                    rankings[key].append((code, detail.get("name"), stats["count"], stats["mean"],
                                                 stats["win_rate"], stats["payoff"]))
                for trade in trades:
                    day = trade["signal_date"]
                    groups[key][day[:7]].append(trade["return_pct"])
                    reasons[key].update(f["reason"] for f in trade["fills"])
                    totals[key]["days"] += trade["days"]
                    markets[key][labels.get(day, "unknown")].append(trade["return_pct"])
    rows = []
    for key, months in groups.items():
        rule, days, idx = key
        years = defaultdict(list)
        for month, returns in months.items():
            years[month[:4]].extend(returns)
        values = [v for series in years.values() for v in series]
        rows.append(dict(rule=rule, days=days, plan_index=idx, reasons=dict(reasons[key]),
                         avg_days=totals[key]["days"] / len(values) if values else None,
                         execution=dict(totals[key]), **summarize(values),
                         months={month: sum(items) / len(items) for month, items in months.items()},
                         markets={key: summarize(items) for key, items in markets[key].items()},
                         years={year: summarize(series) for year, series in sorted(years.items())}))
    return dict(total=len(selected), skipped=skipped, rows=rows,
                params=dict(strategy=strategy.model_dump() if strategy else None, start=str(request.start), end=str(request.end), market=request.market,
                            fee_bps=request.fee_bps, scope=request.scope,
                            plans=[p.model_dump() for p in plans if p], costs=costs.model_dump() if costs else None),
                rankings={f"{r}:{d}" + (f":{i}" if i else ""): items for (r, d, i), items in rankings.items()})
