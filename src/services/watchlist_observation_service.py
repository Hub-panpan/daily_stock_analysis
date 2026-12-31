"""Read shared watchlist history and maintain close-based observation alerts."""
import json
from datetime import datetime, time, timedelta
from math import isfinite

from sqlalchemy import or_, select

from src.core.trading_calendar import get_effective_trading_date, get_market_for_stock
from src.data.stock_index_loader import get_index_stock_name
from src.services.index_board_service import aggregate_bars
from src.services.market_series_indicators import calculate_indicators
from src.services.etf_adjustments import actions, adjusted_bars, store_frames
from src.storage import VERIFIED_ETF_SOURCE, AlertRuleRecord, AlertTriggerRecord, DatabaseManager, StockDaily, WatchlistObservation

SOURCE = "watchlist"
LEVELS = {"target": ("目标价", "above"), "stop": ("止损价", "below")}


class WatchlistObservationService:
    def __init__(self, db=None):
        self.db = db or DatabaseManager.get_instance()

    def identity(self, code):
        return self.db._derive_canonical_id(code) or code.upper()

    def _daily_query(self, code, target):
        return select(StockDaily).where(
            or_(StockDaily.canonical_id == self.identity(code), StockDaily.code == code),
            StockDaily.date <= target,
        )
    def _bars(self, session, code, target, days=None):
        query = self._daily_query(code, target)
        if days is not None:
            query = query.where(StockDaily.date >= target - timedelta(days=days))
        rows = session.scalars(query.order_by(StockDaily.date, StockDaily.updated_at, StockDaily.id))
        unique = {row.date: row for row in rows}
        return [row for row in unique.values() if row.close and row.close > 0 and isfinite(row.close)]

    def _join_reference(self, session, code, observation, target):
        if not observation or not observation.added_at:
            return None
        joined = observation.added_at.date()
        if joined > target:
            return None
        return session.scalar(
            self._daily_query(code, joined)
            .where(StockDaily.close > 0, StockDaily.close < float("inf"))
            .order_by(StockDaily.date.desc(), StockDaily.updated_at.desc(), StockDaily.id.desc())
            .limit(1)
        )

    def _continuous_prices(self, session, code, rows, start, reference, source):
        """Check provider changes against reported daily returns before comparing closes."""
        if not source or not rows[-1].data_source:
            return False
        if rows[0].date > start:
            history = session.scalars(
                self._daily_query(code, rows[-1].date).where(StockDaily.date >= start)
                .order_by(StockDaily.date, StockDaily.updated_at, StockDaily.id)
            )
            rows = list({row.date: row for row in history}.values())
        previous = reference
        for row in rows:
            if row.date < start:
                continue
            if not row.data_source or not row.close or row.close <= 0 or not isfinite(row.close):
                return False
            if row.date == start:
                if abs(row.close - reference) > 0.00001:
                    return False
            elif row.data_source != source:
                # Daily returns are commonly rounded to two decimal places in percentage points.
                if row.pct_chg is None or not isfinite(row.pct_chg):
                    return False
                if abs((row.close / previous - 1) * 100 - row.pct_chg) > 0.00501:
                    return False
            previous, source = row.close, row.data_source
        return True

    def _rules(self, session, code):
        return {json.loads(r.parameters)["level"]: r for r in session.scalars(
            select(AlertRuleRecord).where(AlertRuleRecord.source == SOURCE,
                                         AlertRuleRecord.target == self.identity(code),
                                         AlertRuleRecord.enabled.is_(True))
        )}

    @staticmethod
    def _target(code):
        return get_effective_trading_date(get_market_for_stock(code) or "cn")

    def _summary(self, session, code, rows, target):
        obs = session.get(WatchlistObservation, self.identity(code))
        last = rows[-1] if rows else None
        prev = rows[-2] if len(rows) > 1 else None
        rules = {key: json.loads(rule.parameters) for key, rule in self._rules(session, code).items()}
        ref = obs.reference_price if obs else None
        reference_date = obs.reference_date if obs else None
        reference_source = obs.reference_source if obs else None
        if last and ref is None:
            baseline = self._join_reference(session, code, obs, target)
            if baseline is not None:
                ref, reference_date, reference_source = baseline.close, baseline.date, baseline.data_source
        performance = None
        if (obs and last and ref and reference_date and last.date >= reference_date
                and ref > 0 and isfinite(ref) and (not obs.added_at or obs.added_at.date() <= target)
                and self._continuous_prices(session, code, rows, reference_date, ref, reference_source)):
            performance = (last.close / ref - 1) * 100
        if last and ref and reference_date and last.date >= reference_date and (
                not obs.added_at or obs.added_at.date() <= target):
            events = actions(session, last.code, reference_date, last.date)
            if events:
                baseline = session.scalar(self._daily_query(code, reference_date).where(
                    StockDaily.date == reference_date))
                if baseline and baseline.close:
                    ref = baseline.close
                    for event in events.values():
                        ref /= event.price_step
                    performance = (last.close / ref - 1) * 100
        return {
            "code": code, "name": get_index_stock_name(code), "group": obs.group_name if obs else "", "note": obs.note if obs else "",
            "added_date": obs.added_at.date() if obs and obs.added_at else None,
            "reference_price": ref, "reference_date": reference_date,
            "days": (target - obs.added_at.date()).days + 1 if obs and obs.added_at else None,
            "date": last.date if last else None, "close": last.close if last else None,
            "stale": not last or last.date < target,
            "change": last.pct_chg if last and last.pct_chg is not None else (
                (last.close / prev.close - 1) * 100 if prev and prev.data_source == last.data_source else None),
            "performance": performance,
            "target": rules.get("target", {}).get("price"), "stop": rules.get("stop", {}).get("price"),
            "alerts": [key for key, params in rules.items() if params.get("active")],
        }

    def list(self, codes):
        with self.db.get_session() as session:
            return [self._summary(session, code, self._bars(session, code, target, 30), target)
                    for code in codes for target in [self._target(code)]]

    def detail(self, code, period, as_of=None, *, include_amount=False):
        target = self._target(code)
        if as_of is not None:
            target = min(target, as_of)
        with self.db.get_session() as session:
            rows = self._bars(session, code, target)
            summary = self._summary(session, code, rows, target)
            bars = []
            for index, row in enumerate(rows):
                if not all(value and isfinite(value) for value in (row.open, row.high, row.low, row.close)):
                    continue
                previous = rows[index - 1] if index else None
                change = row.pct_chg
                if change is None and previous and previous.data_source == row.data_source:
                    change = (row.close / previous.close - 1) * 100
                bars.append({**({"amount": row.amount if row.amount is not None and isfinite(row.amount) else None}
                                if include_amount else {}), "date": row.date.isoformat(), "open": row.open, "high": row.high, "low": row.low,
                             "close": row.close, "volume": row.volume,
                             "change_pct": change if change is not None and isfinite(change) else None})
            if bars:
                events = actions(session, rows[-1].code, rows[0].date, rows[-1].date)
                adjusted_bars(bars, events)
            bars = aggregate_bars(bars, period)
            return {**summary, "amount": rows[-1].amount if rows and rows[-1].amount is not None and isfinite(rows[-1].amount) else None,
                    "bars": bars, "indicators": calculate_indicators(bars)}

    def register(self, code):
        def write(session):
            key = self.identity(code)
            if not session.get(WatchlistObservation, key):
                session.add(WatchlistObservation(asset_key=key, added_at=datetime.now()))
        self.db._run_write_transaction("register observation", write)

    def assign_group_if_empty(self, codes, group):
        """Assign a group without moving members that already belong to one."""
        group_name = str(group or "").strip()
        if not group_name:
            return {"grouped": [], "preserved_groups": []}

        grouped = []
        preserved = []

        def write(session):
            now = datetime.now()
            for code in codes:
                key = self.identity(code)
                obs = session.get(WatchlistObservation, key)
                if obs is None:
                    obs = WatchlistObservation(asset_key=key, added_at=now)
                if obs.group_name and obs.group_name != group_name:
                    preserved.append({"code": code, "group": obs.group_name})
                    continue
                obs.group_name = group_name
                session.add(obs)
                grouped.append(code)

        self.db._run_write_transaction("assign watchlist group", write)
        return {"grouped": grouped, "preserved_groups": preserved}

    def save(self, code, *, group, note, target, stop):
        session_day = self._target(code)
        def write(session):
            key = self.identity(code)
            obs = session.get(WatchlistObservation, key) or WatchlistObservation(asset_key=key)
            obs.group_name, obs.note = group, note
            session.add(obs)
            rules = self._rules(session, code)
            for level, price in (("target", target), ("stop", stop)):
                previous = rules.get(level)
                if previous and json.loads(previous.parameters)["price"] == price:
                    continue
                if previous:
                    previous.enabled = False
                if price is not None:
                    label, direction = LEVELS[level]
                    session.add(AlertRuleRecord(
                        source=SOURCE, target=key, name=f"{code} {label}", alert_type="price_cross",
                        parameters=json.dumps({"level": level, "price": price, "direction": direction,
                                               "checked": session_day.isoformat(), "active": False}),
                    ))
        self.db._run_write_transaction("save observation and alerts", write)

    def refresh(self, code):
        from data_provider.base import DataFetcherManager

        target = self._target(code)
        with self.db.get_session() as session:
            cached = self._bars(session, code, target, 730)
        if any(row.data_source == VERIFIED_ETF_SOURCE for row in cached):
            from src.services.amv_rotation import prices
            raw_code = next(row.code for row in cached if row.data_source == VERIFIED_ETF_SOURCE)
            history = prices(raw_code, target.isoformat())
            store_frames(self.db, {raw_code: history})
            returned_dates = {datetime.fromisoformat(day).date() for day in history.index}
        else:
            days = 730 if len(cached) < 60 else min(730, max(10, (target - cached[-1].date).days + 10))
            frame, source = DataFetcherManager().get_daily_data(
                code, start_date=str(target - timedelta(days=days)), end_date=str(target), days=days,
            )
            if frame is None or frame.empty:
                raise ValueError("行情源未返回数据")
            returned_dates = {datetime.fromisoformat(str(value)).date() for value in frame["date"]}
            if target not in returned_dates:
                raise ValueError("行情源尚未返回目标交易日")
            self.db.save_daily_data(frame, code, data_source=source, canonical_id=self.identity(code))

        def write(session):
            rows = self._bars(session, code, target, 730)
            if not rows or rows[-1].date != target:
                return
            obs = session.get(WatchlistObservation, self.identity(code))
            if obs and obs.reference_price is None:
                baseline = self._join_reference(session, code, obs, target)
                if baseline is not None:
                    obs.reference_date = baseline.date
                    obs.reference_price = baseline.close
                    obs.reference_source = baseline.data_source
            for rule in self._rules(session, code).values():
                params = json.loads(rule.parameters)
                for row in rows:
                    if row.date not in returned_dates or row.date.isoformat() <= params["checked"]:
                        continue
                    price = params["price"]
                    hit = row.close >= price if params["direction"] == "above" else row.close <= price
                    if hit and not params["active"]:
                        session.add(AlertTriggerRecord(
                            rule_id=rule.id, target=rule.target, observed_value=row.close,
                            threshold=price, reason=rule.name, data_source=row.data_source,
                            data_timestamp=datetime.combine(row.date, time.min),
                        ))
                    params["active"] = hit
                    params["checked"] = row.date.isoformat()
                rule.parameters = json.dumps(params)
        self.db._run_write_transaction("evaluate watchlist close alerts", write)
