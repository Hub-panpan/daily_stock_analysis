"""Verified exchange candles and point-in-time ETF adjustments."""
from datetime import date, datetime
from math import isfinite

from sqlalchemy import select

from src.storage import (StockCorporateAction, StockDaily, StockDailyCloseGap,
                         VERIFIED_ETF_SOURCE)

FIELDS = ("open", "high", "low", "close")


def adjust_frame(x):
    """Anchor at the last session. Cash is per old unit, split is new/old units."""
    for key in (*FIELDS, "volume", "split", "div"):
        if not x[key].map(isfinite).all():
            raise ValueError(f"Invalid ETF {key}")
    if ((x.low <= 0) | (x.high < x[["open", "close"]].max(axis=1))
            | (x.low > x[["open", "close"]].min(axis=1)) | (x.volume < 0)
            | (x.split <= 0) | (x["div"] < 0)).any():
        raise ValueError("Invalid ETF candle or corporate action")
    previous = x.raw_close.shift()
    if (x["div"] >= previous).any():
        raise ValueError("Invalid ETF dividend")
    x["step"] = x.split / (1 - x["div"].div(previous).fillna(0))
    price = x.step.cumprod()
    shares = x.split.cumprod()
    for key in FIELDS:
        x[key] = x["raw_" + key] * (price / price.iloc[-1])
    x["volume"] = x.raw_volume * (shares.iloc[-1] / shares)
    if x.close.pct_change().abs().max() > .22:
        raise ValueError("ETF price reconciliation failed")


def actions(session, code, start, end):
    event = StockCorporateAction
    return {e.effective_date.isoformat(): e for e in session.scalars(
        select(event).where(event.code == code, event.effective_date > start,
                            event.effective_date <= end).order_by(event.effective_date))}


def adjusted_bars(bars, events):
    """Transform detached dictionaries only. Apply a step strictly before its ex-date."""
    if not events:
        return bars
    price = shares = 1.
    pending = sorted(events.items())
    for bar in reversed(bars):
        while pending and pending[-1][0] > bar["date"]:
            event = pending.pop()[1]
            price /= event.price_step
            shares *= event.split_ratio
        bar["price_scale"] = price
        if bar["date"] in events:
            event = events[bar["date"]]
            bar.update(split_ratio=event.split_ratio, cash_dividend=event.cash_dividend)
        for field in FIELDS:
            if bar.get(field) is not None:
                bar[field] *= price
        if bar.get("volume") is not None:
            bar["volume"] *= shares
    return bars


def store_frames(db, frames):
    """Publish one validated batch atomically. Keep prior history outside the rolling window."""
    now = datetime.now()

    def write(session):
        changed = 0
        for code, x in frames.items():
            if not x.index.is_unique or not x.index.is_monotonic_increasing or x.empty:
                raise ValueError(f"Invalid ETF dates for {code}")
            start, end = map(date.fromisoformat, (x.index[0], x.index[-1]))
            old = {r.date: r for r in session.scalars(select(StockDaily).where(
                StockDaily.code == code, StockDaily.date.between(start, end)))}
            if any(d.isoformat() not in x.index for d in old):
                raise ValueError(f"Missing ETF sessions for {code}")
            known = actions(session, code, start, end)
            event_days = set(x.index[(x.split != 1) | (x["div"] != 0)])
            if known.keys() - event_days:
                raise ValueError(f"Missing previously verified ETF events for {code}")
            for day in sorted(event_days):
                if day == x.index[0]:
                    continue
                row = x.loc[day]
                values = (float(row.split), float(row["div"]), float(row.step))
                event = known.get(day)
                if event:
                    if values != (event.split_ratio, event.cash_dividend, event.price_step):
                        raise ValueError(f"Conflicting ETF event for {code} on {day}")
                else:
                    session.add(StockCorporateAction(
                        code=code, effective_date=date.fromisoformat(day), split_ratio=values[0],
                        cash_dividend=values[1], price_step=values[2], data_source="YahooFinance",
                        updated_at=now))
            averages = {n: x.close.rolling(n).mean() * x.raw_close / x.close for n in (5, 10, 20)}
            changes = x.close.pct_change() * 100
            ratios = x.volume / x.volume.shift().rolling(5).mean()
            identity = db._derive_canonical_id(code)
            for i, day in enumerate(x.index):
                dt = date.fromisoformat(day)
                record = old.get(dt)
                if record is None:
                    record = StockDaily(code=code, date=dt, created_at=now, canonical_id=identity)
                    session.add(record)
                values = {k: float(x["raw_" + k].iat[i]) for k in (*FIELDS, "volume")}
                values.update(data_source=VERIFIED_ETF_SOURCE, ohlc_provenance="observed",
                              volume_provenance="observed")
                for key, series in [("pct_chg", changes), ("volume_ratio", ratios),
                                    *((f"ma{n}", avg) for n, avg in averages.items())]:
                    if isfinite(series.iat[i]):
                        values[key] = round(float(series.iat[i]), 10)
                if any(getattr(record, k) != v for k, v in values.items()):
                    for k, v in values.items():
                        setattr(record, k, v)
                    record.updated_at = now
                    changed += 1
            for gap in session.scalars(select(StockDailyCloseGap).where(
                    StockDailyCloseGap.code == code, StockDailyCloseGap.date.between(start, end))):
                if gap.date.isoformat() in x.index:
                    session.delete(gap)
        return changed

    return db._run_write_transaction("publish verified ETF daily history", write)


def account_trade(bars, entry, end, price, fills, fee, sell_fee, mark, mark_fee=0.):
    """Undo chart scaling on fills; credit distributions once, without reinvestment."""
    buy = price / bars[entry]["price_scale"]
    cost = buy * (1 + fee)
    units, dividends, realized, proceeds, remaining = 1., 0., 0., 0., 1.
    actual = []
    cursor = entry + 1
    for fill in [*fills, None]:
        day = fill["date"] if fill else bars[end]["date"]
        while cursor <= end and bars[cursor]["date"] <= day:
            bar = bars[cursor]
            dividends += units * bar.get("cash_dividend", 0.)
            units *= bar.get("split_ratio", 1.)
            cursor += 1
        if fill:
            raw = fill["price"] / bars[cursor - 1]["price_scale"]
            portion = fill["portion"] / 100
            gain = (raw * units * (1 - sell_fee) + dividends) / cost - 1
            actual.append(dict(fill, price=raw, return_pct=gain * 100))
            realized += portion * gain
            proceeds += raw * units * portion
            remaining -= portion
    marked = (mark / bars[end]["price_scale"] * units * (1 - mark_fee) + dividends) / cost - 1
    return dict(entry_price=buy, fills=actual, return_pct=realized * 100,
                marked_return_pct=(realized + remaining * marked) * 100,
                exit_price=proceeds / units)


def verified_frame(db, code, day):
    """Rebuild only a fully verified window ending on the exact requested date."""
    import pandas as pd
    end = date.fromisoformat(day)
    with db.get_session() as session:
        rows = session.scalars(select(StockDaily).where(
            StockDaily.code == code, StockDaily.date <= end).order_by(StockDaily.date.desc()).limit(650)).all()
        if not rows or rows[0].date != end or rows[0].data_source != VERIFIED_ETF_SOURCE:
            return None
        records = []
        for row in rows:
            if row.data_source != VERIFIED_ETF_SOURCE:
                break
            records.append(dict(day=row.date.isoformat(), **{k: getattr(row, k) for k in (*FIELDS, "volume")}))
        if len(records) < 2:
            return None
        x = pd.DataFrame(records[::-1]).set_index("day")
        for key in (*FIELDS, "volume"):
            x["raw_" + key] = x[key]
        x["split"], x["div"] = 1., 0.
        for dt, event in actions(session, code, date.fromisoformat(x.index[0]), end).items():
            x.loc[dt, ["split", "div"]] = event.split_ratio, event.cash_dividend
    adjust_frame(x)
    return x
