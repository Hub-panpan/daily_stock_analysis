"""Batch evaluation of the same rules used by stock diagnosis."""
import logging
import hashlib
from pathlib import Path
from functools import lru_cache
from math import isclose, isfinite

from sqlalchemy import select

from data_provider.base import _is_etf_code
from data_provider.us_index_mapping import is_us_index_code
from src.services.etf_name_service import load_etf_names
from src.services.stock_list_parser import ParseStatus, parse_analysis_target

from src.core.trading_calendar import get_effective_trading_date, get_market_now, is_market_open
from src.services.screening.config import Config as ScreeningConfig
from src.services.screening.industry import enrich_industry_concepts
from src.services.screening.snapshot import (
    _parse_created_at, _read_last_good_snapshot, _write_last_good_snapshot,
    fetch_snapshot_with_fallback,
)
from src.services.stock_diagnosis_service import StockDiagnosisService
from src.services.watchlist_observation_service import WatchlistObservationService
from src.storage import RuleDaily, RuleMarketSnapshot, StockDaily

logger = logging.getLogger(__name__)
RULE_NAMES = {
    "bottom_violent_k": "底部暴力K",
    "b1": "规则B1",
    "b1_loose": "规则B1宽松版",
    "b1_weekly": "周线B1",
    "b2": "规则B2",
    "b3": "规则B3",
    "red_brick": "形态红砖",
    "single_needle": "单针",
}


def _number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if isfinite(number) and number >= 0 else None


def _same_session_snapshot(path, as_of):
    frame = _read_last_good_snapshot(path, required_columns=["code", "price"], source_errors=[])
    if frame is None:
        return {}
    captured = _parse_created_at(frame.attrs.get("last_good_created_at", ""))
    if captured is None or get_effective_trading_date("cn", captured) != as_of:
        return {}
    captured_day = get_market_now("cn", captured).date()
    if captured_day != as_of and is_market_open("cn", captured_day):
        return {}
    return {
        str(row["code"]).strip(): row for row in frame.to_dict(orient="records")
        if not row.get("最新交易日") or str(row["最新交易日"])[:10] == str(as_of)
    }


@lru_cache(maxsize=1)
def _version():
    files = ("stock_diagnosis_service.py", "market_series_indicators.py",
             "index_board_service.py", "watchlist_observation_service.py")
    return hashlib.sha256(b"".join(Path(__file__).with_name(f).read_bytes() for f in files)).hexdigest()


def _complete(row):
    return (all(_number(row.get(k)) for k in ("price", "total_mv", "circ_mv"))
            and _number(row.get("turnover_rate")) is not None)


def closing_universe(db, day):
    service = RuleScreeningService(db)
    codes = service._local_codes(day)
    identities = {service.observations.identity(code) for code in codes}
    with db.get_session() as session:
        rows = session.execute(select(StockDaily.canonical_id, StockDaily.close).where(
            StockDaily.date == day, StockDaily.close > 0).order_by(StockDaily.updated_at, StockDaily.id))
        return {identity[2:]: price for identity, price in rows
                if identity in identities and identity[:2] in {"sh", "sz", "bj"}}


def quote_coverage(quotes, closes):
    return sum(_complete(quotes.get(code, {})) and
               isclose(float(quotes[code]["price"]), price, rel_tol=0, abs_tol=.005)
               for code, price in closes.items())


def market_snapshot(db, path, day, progress=None, refresh=False, closes=None):
    with db.get_session() as session:
        saved = session.get(RuleMarketSnapshot, day)
        previous = saved.quotes if saved else {}
    if not path:
        return previous
    rows = _same_session_snapshot(path, day)
    if closes is None and (refresh or not previous or rows):
        closes = closing_universe(db, day)
    closes = closes or {}
    if get_market_now("cn").date() == day and (refresh or not previous):
        if not rows or (closes and quote_coverage(rows, closes) < len(closes) * .99):
            _refresh_snapshot_for_session(path, day, progress, force=True)
            fresh = _same_session_snapshot(path, day)
            if quote_coverage(fresh, closes) >= quote_coverage(rows, closes):
                rows = fresh
    if not rows:
        return previous
    quotes = dict(previous)
    for code, row in rows.items():
        if _number(row.get("price")) is None:
            continue
        if code in closes and not isclose(float(row["price"]), closes[code], rel_tol=0, abs_tol=.005):
            continue
        fields = _result_market_fields(row, {"close": float(row["price"])})
        if _complete(quotes.get(code, {})) and not _complete(row):
            continue
        old = quotes.get(code, {})
        if old.get("price") == float(row["price"]):
            for key in ("industry", "concepts"):
                if not fields.get(key) and old.get(key):
                    fields[key] = old[key]
        quotes[code] = dict(fields, price=float(row["price"]))
    if quotes != previous:
        db._run_write_transaction("archive closing quotes", lambda session:
                                  session.merge(RuleMarketSnapshot(day=day, quotes=quotes)))
    return quotes


def _refresh_snapshot_for_session(path, as_of, progress=None, *, force=False):
    """Ensure the last-good snapshot covers ``as_of`` before rule screening.

    Rule screening reads market fields from the shared last-good snapshot but
    never refreshes it - only the general screening pipeline does. When the user
    only runs rule screening, that snapshot stays stale and every result loses
    market cap / turnover. Refresh it here so a same-session run persists the
    fields in the saved result (and the refreshed snapshot serves later runs).

    Historical sessions are left alone: a live snapshot can never reproduce a
    past session's closing quote, and overwriting the cache would break the
    same-session guard for the current day.
    """
    if not path:
        return
    if as_of != get_effective_trading_date("cn"):
        return

    if not force and any(_complete(row) for row in _same_session_snapshot(path, as_of).values()):
        return

    if progress:
        progress(2, "正在刷新当日行情快照")
    try:
        config = ScreeningConfig.from_env()
        frame = fetch_snapshot_with_fallback(
            config.snapshot_source_priority,
            required_columns=[
                "code", "price", "amount", "total_mv", "circ_mv", "turnover_rate"
            ],
            fallback_snapshot_path=path,
            fallback_max_age_hours=config.snapshot_fallback_max_age_hours,
            cache_ttl_seconds=0,
        )
        if frame.attrs.get("fallback_used") or frame.attrs.get("stale"):
            # All live sources failed and the loader returned the old cache.
            # Writing it back would relabel stale data as a fresh snapshot.
            logger.warning("Rule screening snapshot refresh used stale cache; skipping rewrite")
            return
        if config.industry_provider not in {"", "none", "off", "false"} or config.industry_map_files:
            frame, notes = enrich_industry_concepts(
                frame,
                map_files=config.industry_map_files,
                provider=config.industry_provider,
                max_boards=config.industry_provider_max_boards,
                provider_cache_dir=config.industry_provider_cache_dir,
                provider_cache_ttl_hours=config.industry_provider_cache_ttl_hours,
            )
            for note in notes:
                logger.info("Rule screening industry enrichment: %s", note)
        _write_last_good_snapshot(path, frame, source_priority=config.snapshot_source_priority)
    except Exception:
        # A stale snapshot is still usable for screening itself; only the
        # market columns go empty. Never fail the run over a snapshot refresh.
        logger.warning("Rule screening snapshot refresh failed", exc_info=True)


def _result_market_fields(quote, detail):
    amount = _number(detail.get("amount"))
    price = _number(quote.get("price"))
    # A last-good snapshot can be older than its capture date. Verify its
    # closing price matches the requested daily candle before joining metrics.
    if price is None or not isclose(price, detail["close"], rel_tol=0, abs_tol=0.005):
        return {"amount": amount}
    raw_concepts = quote.get("concepts")
    if isinstance(raw_concepts, str):
        raw_concepts = raw_concepts.replace("，", ",").replace("、", ",").split(",")
    concepts = list(dict.fromkeys(value.strip() for value in raw_concepts
                                  if isinstance(value, str) and value.strip() not in {"", "-", "--"})) \
        if isinstance(raw_concepts, list) else []
    return {
        "concepts": concepts,
        "amount": _number(quote.get("amount")) if amount is None else amount,
        "total_mv": _number(quote.get("total_mv")),
        "circ_mv": _number(quote.get("circ_mv")),
        "turnover_rate": _number(quote.get("turnover_rate")),
        "industry": quote["industry"].strip()
        if isinstance(quote.get("industry"), str) and quote["industry"].strip() not in {"", "-", "--"}
        else None,
    }


class RuleScreeningService:
    def __init__(self, db, snapshot_path=None):
        self.db = db
        self.snapshot_path = snapshot_path
        self.observations = WatchlistObservationService(db)
        self.diagnosis = StockDiagnosisService(self.observations)

    def _local_codes(self, as_of, *, etf_only=False):
        with self.db.get_session() as session:
            rows = session.execute(
                select(StockDaily.code)
                .where(StockDaily.date <= as_of).distinct()
                .order_by(StockDaily.code)
            ).all()
        known_etfs = {f"{row['market'].lower()}{row['code']}" for row in load_etf_names()}
        selected = {}
        for (code,) in rows:
            target = parse_analysis_target(code)
            if target.asset_type != ParseStatus.STOCK or is_us_index_code(code):
                continue
            etf_code = target.exchange in {"SH", "SZ"} and _is_etf_code(code)
            if etf_only:
                if not etf_code or target.canonical_id not in known_etfs:
                    continue
            elif etf_code:
                # Unconfirmed fund codes are not ordinary stocks either.
                continue
            selected.setdefault(target.canonical_id, code)
        return list(selected.values())

    def screen(self, request, watchlist, run_id, progress, *, precompute=False):
        as_of = request.as_of

        codes = (watchlist if request.scope == "watchlist" else
                 self._local_codes(as_of, etf_only=request.scope == "local_etf"))
        unique = {}
        for code in codes:
            unique.setdefault(self.observations.identity(code), code)
        codes = list(unique.values())
        snapshot = {} if request.scope == "local_etf" else market_snapshot(
            self.db, self.snapshot_path, as_of, progress)
        identities = {code: identity for identity, code in unique.items()}
        with self.db.get_session() as session:
            cached = dict(session.execute(select(RuleDaily.identity, RuleDaily.detail).where(
                RuleDaily.day == as_of, RuleDaily.version == _version())).all())
        pending = []

        def flush():
            def save(session):
                for item in pending:
                    session.merge(RuleDaily(**item))

            if pending:
                self.db._run_write_transaction("save daily rules", save)
                pending.clear()

        floor = getattr(request, "min_cap_yi", None) if request.scope == "local" else None
        below = missing = 0
        if floor:
            eligible = []
            for code in codes:
                identity = self.observations.identity(code)
                cap = _number(snapshot.get(identity[2:], {}).get("total_mv"))
                if not cap:
                    missing += 1
                elif cap < floor * 1e8:
                    below += 1
                else:
                    eligible.append(code)
            codes = eligible
        results = []
        counts = {"evaluated": 0, "no_quote": 0, "insufficient": 0, "failed": 0}
        for index, code in enumerate(codes, 1):
            try:
                identity = identities[code]
                detail = cached.get(identity)
                if detail is None:
                    raw = self.diagnosis.detail(code, "daily", as_of, include_signals=False)
                    detail = {key: raw.get(key) for key in ("close", "change", "amount")}
                    detail["bars"] = [{"date": raw["bars"][-1]["date"]}] if raw["bars"] else []
                    detail["rules"] = [{"name": r["name"], "status": r["status"]} for r in raw["rules"]]
                    if detail["bars"] and detail["bars"][0]["date"] == str(as_of):
                        pending.append(dict(identity=identity, day=as_of, version=_version(), detail=detail))
                if not detail["bars"] or detail["bars"][-1]["date"] != as_of.isoformat():
                    counts["no_quote"] += 1
                else:
                    if floor:
                        quote = snapshot[self.observations.identity(code)[2:]]
                        if not _result_market_fields(quote, detail).get("total_mv"):
                            missing += 1
                            continue
                    by_name = {rule["name"]: rule["status"] for rule in detail["rules"]}
                    statuses = {key: by_name[RULE_NAMES[key]] for key in request.rules}
                    matched = [key for key, status in statuses.items() if status == "matched"]
                    unresolved = any(status in {"insufficient", "unverified"} for status in statuses.values())
                    hit = bool(matched) if request.match == "any" else len(matched) == len(statuses)
                    decided = hit or not unresolved or (
                        request.match == "all" and "unmatched" in statuses.values()
                    )
                    counts["evaluated" if decided else "insufficient"] += 1
                    if hit:
                        identity = self.observations.identity(code)
                        quote = snapshot.get(identity[2:], {}) if identity[:2] in {"sh", "sz", "bj"} else {}
                        results.append({"code": code, "close": detail["close"], "change": detail["change"],
                                        "rules": matched, "statuses": statuses,
                                        **_result_market_fields(quote, detail)})
            except Exception:
                counts["failed"] += 1
                logger.exception("Rule screening data read failed code=%s", code)
            if len(pending) >= 100:
                flush()
            if index == len(codes) or index % 10 == 0:
                progress(5 + int(index / len(codes) * 90), f"已检查 {index}/{len(codes)} 只")
        flush()
        results.sort(key=lambda row: (-len(row["rules"]), row["code"]))
        payload = {
            "run_id": run_id, "strategy": "rule_screening", "market": "rule_local",
            "as_of": as_of.isoformat(), "scope": request.scope, "rules": request.rules,
            "match": request.match, "total": len(unique) - below - missing, **counts,
            "min_cap_yi": floor, "below_cap": below, "missing_cap": missing,
            "candidate_count": len(results), "results": results,
        }
        if precompute:
            existing = self.db.get_screening_run(run_id)
            if existing and all(existing["result"].get(k) == v for k, v in payload.items()):
                return {**payload, "saved": True}
        if floor and missing and not payload["total"] and not below:
            raise ValueError(f"{as_of} 缺少可核验的收盘市值，无法执行市值筛选。请清空最低总市值后重试。")
        saved = bool(self.db.save_screening_run(payload))
        return {**payload, "saved": saved}
