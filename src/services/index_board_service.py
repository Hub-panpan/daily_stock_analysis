"""Local-first index board and explicit, validated market-series imports."""
from __future__ import annotations

import json
import math
from datetime import date, timedelta
from pathlib import Path
from threading import Lock

import pandas as pd
from sqlalchemy import select

from src.config import get_config
from src.core.trading_calendar import get_market_now, get_effective_trading_date
from src.storage import DatabaseManager, MarketSeriesDaily, MarketSeriesRegime
from src.services.market_series_indicators import amv_ma10_trade_signals, calculate_indicators, replay_regimes

CATALOG = {
    "amv": (None, "活跃市值"),
    "sh": ("sh000001", "上证指数"),
    "sz": ("sz399001", "深证成指"),
    "star50": ("sh000688", "科创50"),
    "growth": ("sz399006", "创业板指"),
}
_LOCKS = {key: Lock() for key in CATALOG}


def validate_bars(rows):
    """Reject invalid OHLC rather than persisting partial or invented prices."""
    validated = {}
    for row in rows:
        day = date.fromisoformat(str(row["date"])[:10])
        values = {key: float(row[key]) for key in ("open", "high", "low", "close")}
        if not all(math.isfinite(v) and v > 0 for v in values.values()):
            raise ValueError(f"{day}: OHLC 必须是有限正数")
        if values["low"] > min(values["open"], values["close"]) or values["high"] < max(
            values["open"], values["close"]
        ) or values["low"] > values["high"]:
            raise ValueError(f"{day}: OHLC 范围无效")
        volume = row.get("volume")
        if volume is not None:
            volume = float(volume)
            if not math.isfinite(volume) or volume < 0:
                raise ValueError(f"{day}: 成交量无效")
        if day in validated:
            raise ValueError(f"重复日期: {day}")
        validated[day] = {"date": day, **values, "volume": volume}
    return [validated[day] for day in sorted(validated)]


def validate_regimes(data, bars):
    spans = data.get("spans")
    thresholds = data.get("thresholds")
    if spans is None and thresholds is None:
        return [], None
    if not spans or not isinstance(thresholds, dict):
        raise ValueError("多空区间和阈值必须同时提供")
    for key in ("long_daily", "long_2d", "short_daily"):
        value = thresholds.get(key)
        if not isinstance(value, (float, int)) or not math.isfinite(value):
            raise ValueError("多空阈值无效")
        if not (0 < value < 1 if key != "short_daily" else -1 < value < 0):
            raise ValueError("多空阈值范围无效")
    days = {str(b["date"]) for b in bars}
    validated = []
    for span in spans:
        start, end, kind = span.get("start"), span.get("end"), span.get("kind")
        if start not in days or end not in days or start > end or type(kind) is not int or kind not in (0, 1):
            raise ValueError("多空区间日期或状态无效")
        if validated and validated[-1]["end"] >= start:
            raise ValueError("多空区间重叠或未排序")
        validated.append({"start": start, "end": end, "kind": kind})
    states = []
    j = 0
    for bar in bars:
        day = str(bar["date"])
        while j < len(validated) - 1 and validated[j]["end"] < day:
            j += 1
        span = validated[j]
        if not span["start"] <= day <= span["end"]:
            raise ValueError("多空区间未覆盖全部日线")
        states.append(span["kind"])
    replay = replay_regimes(bars, thresholds, states[0])
    if replay != states:
        raise ValueError("多空区间与阈值重放不一致")
    current = data.get("current", {})
    if "state" in current and current["state"] != states[-1]:
        raise ValueError("当前多空状态与区间不一致")
    if "days_in_state" in current:
        last_start = validated[-1]["start"]
        if current["days_in_state"] != sum(str(b["date"]) >= last_start for b in bars):
            raise ValueError("当前多空持续天数与区间不一致")
    return validated, thresholds


def import_amv(path: Path, db=None, **kwargs):
    from src.services.market_series_ledger import import_amv_file
    return import_amv_file(path, db, **kwargs)


def index_volume(value, source):
    """Normalize verified provider units for this board without rewriting raw DB bars."""
    if value is None or not math.isfinite(float(value)) or value < 0:
        return None
    if source == "AkshareFetcher":
        # This index route uses stock_zh_index_daily_em: volume is in lots.
        return float(value) * 100
    if source in {"TencentFetcher", "Akshare/Sina"}:
        return float(value)
    # Yahoo index volume is not comparable to the underlying mainland share volume.
    return None


def aggregate_bars(bars, period):
    if period == "daily" or not bars:
        return bars
    frame = pd.DataFrame(bars)
    frame["date"] = pd.to_datetime(frame["date"])
    frequency = {"weekly": "W-SUN", "quarterly": "Q"}.get(period, "M")
    grouped = frame.groupby(frame["date"].dt.to_period(frequency))
    result = []
    for _, group in grouped:
        result.append({
            "date": group.iloc[0]["date"].strftime("%Y-%m-%d"),
            "open": float(group.iloc[0]["open"]), "close": float(group.iloc[-1]["close"]),
            "high": float(group["high"].max()), "low": float(group["low"].min()),
            "period_end": group.iloc[-1]["date"].strftime("%Y-%m-%d"),
            **({"amount": float(group["amount"].sum()) if group["amount"].notna().all() else None}
               if "amount" in group else {}),
            "volume": float(group["volume"].sum()) if group["volume"].notna().all() else None,
        })
    return result


class IndexBoardService:
    def __init__(self, db=None):
        self.db = db or DatabaseManager.get_instance()

    def read(self, key, period="daily", window="1y", as_of=None):
        code, name = CATALOG[key]
        today = as_of or get_market_now("cn").date()
        start = today - timedelta(days=366 if window == "1y" else 366 * 2 if window == "2y" else 366 * 5) if window != "all" else date(1990, 1, 1)
        imported_at = None
        regimes = []
        regime_summary = None
        if key == "amv":
            with self.db.get_session() as session:
                rows = session.execute(select(MarketSeriesDaily).where(
                    MarketSeriesDaily.series_key == key,
                    MarketSeriesDaily.date <= today,
                ).order_by(MarketSeriesDaily.date)).scalars().all()
                bars = [{"date": str(r.date), **{f: getattr(r, f) for f in ("open", "high", "low", "close", "volume")}} for r in rows]
                regime_rows = session.execute(select(MarketSeriesRegime).where(
                    MarketSeriesRegime.series_key == key,
                ).order_by(MarketSeriesRegime.start_date)).scalars().all()
                regimes = [{"start": str(r.start_date), "end": str(r.end_date), "kind": r.kind} for r in regime_rows]
                if rows and regime_rows:
                    last = next((r for r in reversed(regime_rows) if r.start_date <= rows[-1].date <= r.end_date), None)
                    if last:
                        regime_summary = {
                            "kind": last.kind, "start": str(last.start_date),
                            "days": sum(last.start_date <= row.date <= rows[-1].date for row in rows),
                            "as_of": str(rows[-1].date), "thresholds": json.loads(last.thresholds_json),
                            "rule_version": last.rule_version,
                        }
                source = rows[-1].source if rows else None
                imported_at = max(r.imported_at for r in rows).isoformat() if rows else None
                updated = imported_at
        else:
            rows = self.db.get_data_range(code, date(1990, 1, 1), today)
            bars = [{"date": str(r.date), **{f: getattr(r, f) for f in ("open", "high", "low", "close", "volume")}} for r in rows]
            for bar, row in zip(bars, rows):
                bar["volume"] = index_volume(row.volume, row.data_source)
            source = rows[-1].data_source if rows else None
            updated = max(r.updated_at for r in rows).isoformat() if rows else None
        latest = bars[-1] if bars else None
        previous = bars[-2]["close"] if len(bars) > 1 else None
        change_pct = (latest["close"] / previous - 1) * 100 if latest and previous else None
        # Aggregate complete history first, calculate indicators, then slice the display window.
        complete = aggregate_bars(bars, period)
        indicators = calculate_indicators(complete)
        regime_index = 0
        for bar in complete:
            end = bar.get("period_end", bar["date"])
            while regime_index < len(regimes) - 1 and regimes[regime_index]["end"] < end:
                regime_index += 1
            span = regimes[regime_index] if regimes else None
            bar["regime"] = span["kind"] if span and span["start"] <= end <= span["end"] else None
        selected = [b for b in complete if b.get("period_end", b["date"]) >= str(start)]
        selected_dates = {b["date"] for b in selected}
        regime_turns = []
        if regimes and selected:
            from src.services.market_series_ledger import _states

            previous_state = None
            for day, state in _states(bars, regimes).items():
                if day >= selected[0]["date"] and previous_state is not None and state is not None and state != previous_state:
                    regime_turns.append({"date": day, "kind": state})
                previous_state = state
        trade_events = list(amv_ma10_trade_signals(bars)) if key == "amv" and bars else []
        trade_position = None
        if key == "amv" and bars:
            trade_position = {
                "holding": bool(trade_events and trade_events[-1]["kind"]),
                "last_signal": trade_events[-1] if trade_events else None,
                "last_exit": next((event for event in reversed(trade_events) if event["kind"] == 0), None),
            }
        trade_signals = [event for event in trade_events if event["date"] >= selected[0]["date"]] if selected else []
        return {
            "auto_update_enabled": bool(getattr(get_config(), "index_board_auto_update_enabled", False)),
            "completed_target": str(get_effective_trading_date('cn')),
            "is_stale": bool(bars and bars[-1]['date'] < str(as_of or get_effective_trading_date('cn'))),
            "is_partial": bool(bars and bars[-1]['date'] > str(get_effective_trading_date('cn'))),
            "key": key, "name": name, "code": code, "unit": "亿元" if key == "amv" else "点",
            "source": source, "updated_at": updated, "imported_at": imported_at,
            "coverage_start": bars[0]["date"] if bars else None,
            "coverage_end": bars[-1]["date"] if bars else None,
            "latest": latest, "change_pct": change_pct, "period": period, "window": window,
            "data": selected, "cached": True,
            "indicators": [b for b in indicators if b["date"] in selected_dates],
            "regime": regime_summary,
            "regimes": [r for r in regimes if r["end"] >= str(start)],
            "regime_turns": regime_turns,
            "trade_signals": trade_signals,
            "trade_position": trade_position,
            "notice": "手工导入历史数据，不会自动更新；成交量为来源原始值" if key == "amv" else (
                "本地历史行情；成交量单位：股；最后一根可能尚未收盘"
                + ("；部分成交量口径未知，未绘制" if any(b["volume"] is None for b in selected) else "")
            ),
        }

    def refresh(self, key, window="1y", *, completed_target=None):
        if key == "amv":
            raise ValueError("活跃市值仅通过本地文件导入更新")
        if not _LOCKS[key].acquire(blocking=False):
            raise RuntimeError("该指数正在更新，请稍后重试")
        try:
            from data_provider.base import DataFetcherManager
            code, _ = CATALOG[key]
            today = get_market_now("cn").date()
            requested_start = today - timedelta(days=366 if window == "1y" else 366 * 2 if window == "2y" else 366 * 5) if window != "all" else date(1990, 1, 1)
            cached = self.db.get_data_range(code, date(1990, 1, 1), today)
            # Backfill requested history if needed; otherwise refresh a recent overlap.
            start = requested_start
            if cached and cached[0].date <= requested_start + timedelta(days=10):
                start = max(requested_start, cached[-1].date - timedelta(days=7))
            frame, source = DataFetcherManager().get_daily_data(
                code, start_date=str(start), end_date=str(today), days=(today - start).days + 1,
            )
            if frame is None or frame.empty:
                raise ValueError("数据源未返回行情，可继续查看本地历史")
            frame = frame.copy()
            frame["date"] = pd.to_datetime(frame["date"]).dt.strftime("%Y-%m-%d")
            frame = frame[(frame["date"] >= str(start)) & (frame["date"] <= str(today))]
            if frame.empty:
                raise ValueError("数据源未返回请求范围内的行情")
            validate_bars(frame[["date", "open", "high", "low", "close"]].to_dict("records"))
            self.db.save_daily_data(frame, code, data_source=source, canonical_id=code)
            result = {"updated": len(frame), "source": source}
            if completed_target is not None:
                result["target_returned"] = str(completed_target) in set(frame["date"])
            return result
        finally:
            _LOCKS[key].release()
