"""ETH spot paper monitoring. All exchange timestamps are UTC seconds."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import logging
from threading import Lock
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select

from src.config import get_config
from src.notification_contracts import is_feishu_static_configured
from src.services.index_board_service import aggregate_bars
from src.services.eth_market import SYMBOLS, QuoteUnavailable, fetch_bars, weekly_snapshot
from src.services.market_series_indicators import calculate_indicators
from src.services.stock_diagnosis_service import StockDiagnosisService, _b1_series
from src.storage import (
    AlertNotificationRecord, AlertTriggerRecord, CryptoKline, CryptoPaperTrade, EthMonitor, get_db,
)

logger = logging.getLogger(__name__)
DAY = 86400
FOUR = 14400
CN = timezone(timedelta(hours=8))
SYMBOL = "ETHUSDT"
RULES = ["规则B1", "规则B1宽松版", "规则B2", "规则B3", "形态红砖", "单针", "底部暴力K", "周线B1",
         "S1最大量阴线", "跌破白线", "KDJ高位转头", "MACD死叉", "4H KDJ转头", "4H 砖形图转红"]
_fetch_locks = {symbol: Lock() for symbol in SYMBOLS}
_worker = Lock()


class Plan(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    enabled: bool = False
    rule: Literal["规则B1宽松版", "规则B1", "规则B2", "规则B3", "单针", "底部暴力K", "形态红砖"] = "规则B1宽松版"
    confirm: Literal["direct", "kdj", "brick"] = "direct"
    hours: Literal[12, 24, 48, 72] = 24
    size: float = Field(50, gt=0, le=100)
    stop: float = Field(5, gt=0, lt=100)
    target: float = Field(0, ge=0, le=1000)
    activate: float = Field(0, ge=0, le=1000)
    trail: float = Field(0, ge=0, lt=100)
    days: int = Field(30, ge=1, le=90)
    fee: float = Field(.15, ge=0, le=5)

    @model_validator(mode="after")
    def paired_trail(self):
        if bool(self.trail) != bool(self.activate):
            raise ValueError("移动止盈需同时设置启动与回撤百分比")
        return self


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    brief: bool = True
    time: str = Field("08:05", pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    signals: bool = True
    trades: bool = True
    watch: list[str] = RULES[:11]
    plans: dict[str, Plan] = {
        "A": Plan(), "B": Plan(confirm="kdj", hours=12), "C": Plan(confirm="brick"),
        "D": Plan(rule="规则B1", days=10, stop=15, activate=10, trail=5),
    }

    @model_validator(mode="after")
    def validate_keys(self):
        if set(self.plans) != set("ABCD") or not set(self.watch).issubset(RULES):
            raise ValueError("Invalid strategy or alert selection")
        return self


def market(db, period, now, symbol=SYMBOL):
    """Only download missing closed bars plus overlap and the current quote."""
    step = {"1d": DAY, "4h": FOUR}[period]
    boundary = int(now.timestamp()) // step * step
    with _fetch_locks[symbol]:
        with db.get_session() as session:
            query = select(CryptoKline).filter_by(symbol=symbol, period=period).where(
                CryptoKline.opened < boundary).order_by(CryptoKline.opened.desc()).limit(999)
            cached = {r.opened: r.bar for r in session.scalars(query)}
            missing = (boundary - max(cached, default=boundary - 1000 * step)) // step
            limit = 1000 if len(cached) < 998 else min(1000, max(3, missing + 1))
            session.rollback()
            bars, quote = fetch_bars(period, step, limit, now, symbol)
            for bar in bars:
                opened = bar["opened"]
                if cached.get(opened) != bar:
                    session.merge(CryptoKline(symbol=symbol, period=period, opened=opened, bar=bar))
                cached[opened] = bar
            ordered = [cached[t] for t in sorted(cached)[-999:]]
            if len(ordered) < 114 or any(y["opened"] - x["opened"] != step for x, y in zip(ordered, ordered[1:])):
                raise QuoteUnavailable()
            for i in range(1, len(ordered)):
                ordered[i]["change_pct"] = (ordered[i]["close"] / ordered[i - 1]["close"] - 1) * 100
            if period == "1d":
                # Store only complete UTC weeks. Recompute the newest week on overlap.
                monday = next(i for i, b in enumerate(ordered[:7])
                              if datetime.fromtimestamp(b["opened"], timezone.utc).weekday() == 0)
                full = ordered[monday:monday + (len(ordered) - monday) // 7 * 7]
                latest = session.query(CryptoKline).filter_by(symbol=symbol, period="1w").order_by(
                    CryptoKline.opened.desc()).first()
                start = latest.opened if latest else 0
                for offset in range(0, len(full), 7):
                    ts = full[offset]["opened"]
                    if ts < start:
                        continue
                    week = aggregate_bars(full[offset:offset + 7], "weekly")[0]
                    if not latest or latest.opened != ts or latest.bar != week:
                        session.merge(CryptoKline(symbol=symbol, period="1w", opened=ts, bar=week))
            session.commit()
            return ordered, quote


def daily_rules(bars):
    lines = calculate_indicators(bars)
    result = StockDiagnosisService.diagnose_bars(
        dict(bars=bars, indicators=lines, change=bars[-1]["change_pct"]), "daily", include_signals=False)
    hits = [r["name"] for r in result["rules"] if r["period"] == "daily" and r["status"] == "matched"]
    from src.services.stock_diagnosis_service import _s1_markers
    if any(m["date"] == bars[-1]["date"] for m in _s1_markers(bars[-31:])):
        hits.append("S1最大量阴线")
    if bars[-2]["close"] >= lines[-2]["white"] and bars[-1]["close"] < lines[-1]["white"]:
        hits.append("跌破白线")
    j, dif, _ = _b1_series(bars)
    if j[-3] <= j[-2] > 80 and j[-1] < j[-2]:
        hits.append("KDJ高位转头")
    dea = dif[0]
    for value in dif[1:-1]:
        dea = .8 * dea + .2 * value
    if dif[-2] >= dea and dif[-1] < dea:
        hits.append("MACD死叉")
    weekly = weekly_snapshot(bars)
    if weekly and weekly["rules"][0]["status"] == "matched":
        hits.append("周线B1")
    return hits, lines[-1], float(j[-1]), float(dif[-1])


def confirmation_at(j, lines, i):
    return {"kdj": bool(j[i-2] >= j[i-1] < 20 and j[i] > j[i-1]),
            "brick": lines[i]["brick_direction"] > 0 >= lines[i-1]["brick_direction"]}


def confirmations(bars):
    return confirmation_at(_b1_series(bars)[0], calculate_indicators(bars), len(bars)-1)


def order(name, plan, stamp, price):
    return dict(name=name, plan=plan.model_dump(), entered=stamp, entry=price, high=price,
                stop=price * (1 - plan.stop / 100), due=stamp + DAY * plan.days)


def evaluate_exit(trade, bar, next_open=None):
    """Use the prior day's high for trailing stops. Stop first on ambiguous candles."""
    p = Plan(**trade["plan"])
    entry = trade["entry"]
    stop = trade["stop"]
    target = entry * (1 + p.target / 100)
    if bar["open"] <= stop:
        return "止损" if stop < entry else "移动止盈", bar["open"]
    if p.target and bar["open"] >= target:
        return "止盈", bar["open"]
    if bar["low"] <= stop:
        return "止损" if stop < entry else "移动止盈", stop
    if p.target and bar["high"] >= target:
        return "止盈", target
    trade["high"] = max(trade["high"], bar["high"])
    end = bar["opened"] + FOUR
    if next_open is not None:
        if end >= trade["due"]:
            return "到期", next_open
        if end % DAY == 0 and p.trail and trade["high"] >= entry * (1 + p.activate / 100):
            trade["stop"] = max(stop, trade["high"] * (1 - p.trail / 100))
    return None


def net(trade, price):
    fee = trade["plan"]["fee"] / 100
    return (price / trade["entry"] * (1 - fee) / (1 + fee) - 1) * 100


def local(stamp):
    return datetime.fromtimestamp(stamp, CN).strftime("%m-%d %H:%M")


def summary(settings, state, bars, price):
    hits, line, j, dif = daily_rules(bars)
    matched = "、".join(k for k in hits if k in settings.watch) or "无"
    rows = [f"ETH/USDT · 现价 {price:,.2f} USDT",
            f"UTC 日线 {bars[-1]['date']} · 收盘 {bars[-1]['close']:,.2f} · {bars[-1]['change_pct']:+.2f}%",
            f"白线 {line['white']:.2f} · 黄线 {line['yellow']:.2f} · J {j:.2f} · DIF {dif:.2f}",
            f"日周线命中 {matched}"]
    for name, plan in settings.plans.items():
        trade = state.get("open", {}).get(name)
        pending = state.get("pending", {}).get(name)
        if trade:
            rows.append(f"{name} 模拟持仓 {net(trade, price):+.2f}% · 止损 {trade['stop']:.2f} · 到期 {local(trade['due'])}")
        elif pending:
            rows.append(f"{name} 等待确认至 {local(pending)}")
        elif plan.enabled:
            rows.append(f"{name} 空仓")
    return "\n".join(rows)


def configure(db, settings, now):
    stamp = int(now.timestamp())
    with db.get_session() as session:
        record = session.get(EthMonitor, 1)
        if record is None:
            record = EthMonitor(id=1, state={}, settings=Settings().model_dump())
            session.add(record)
        old = Settings(**record.settings)
        state = deepcopy(record.state)
        if state.get("open") and not settings.enabled:
            raise ValueError("存在模拟持仓，请先关闭各策略的新开仓，待持仓结束后再停用监测")
        if settings.enabled and not old.enabled:
            state.update(cursor=stamp // FOUR * FOUR, activated=stamp, checked=0)
        if not settings.enabled:
            state["pending"] = {}
            state["outbox"] = []
        for name, plan in settings.plans.items():
            if plan != old.plans[name]:
                state.get("pending", {}).pop(name, None)
                state.setdefault("since", {})[name] = stamp
        if settings.brief and (not old.brief or not old.enabled or settings.time != old.time):
            state["brief_since"] = stamp
        record.settings = settings.model_dump()
        record.state = state
        session.commit()


def advance(session, state, cfg, daily, four, current, now):
    stamp = int(now.timestamp())
    opened = state.setdefault("open", {})
    pending = state.setdefault("pending", {})
    messages = []
    cursor = state["cursor"]
    if cursor < four[0]["opened"] or cursor > current["opened"]:
        raise QuoteUnavailable()

    def emit(text, notify, when):
        session.add(AlertTriggerRecord(target=SYMBOL, reason=text, data_source="binance",
                                       data_timestamp=datetime.fromtimestamp(when, timezone.utc).replace(tzinfo=None)))
        if notify:
            messages.append(text)

    def enter(name, plan, when, price):
        trade = order(name, plan, when, price)
        session.add(CryptoPaperTrade(strategy=name, entered=when, data=trade))
        session.flush()
        opened[name] = trade
        emit(f"{name} 模拟开仓 · {plan.rule} · {local(when)} · {price:.2f} · 止损 {trade['stop']:.2f}", cfg.trades, when)

    def check(bar, next_open=None):
        for name, t in list(opened.items()):
            if bar["opened"] < t["entered"]:
                continue
            result = evaluate_exit(t, bar, next_open)
            if not result:
                continue
            reason, price = result
            when = stamp if next_open is None else bar["opened"] + FOUR
            t.update(closed=when, exit=price, reason=reason, profit=net(t, price))
            row = session.query(CryptoPaperTrade).filter_by(strategy=name, entered=t["entered"]).one()
            row.closed, row.data = when, deepcopy(t)
            del opened[name]
            emit(f"{name} 模拟平仓 · {reason} · {price:.2f} · 净收益 {t['profit']:+.2f}%", cfg.trades, when)

    for i, bar in enumerate(four):
        if bar["opened"] < cursor:
            continue
        end = bar["opened"] + FOUR
        price = (four[i + 1] if i + 1 < len(four) else current)["open"]
        if i < 113:
            raise QuoteUnavailable()
        check(bar, price)
        confirm = confirmations(four[:i + 1])
        alerts = [label for key, label in (("kdj", "4H KDJ转头"), ("brick", "4H 砖形图转红")) if confirm[key]]
        for name, until in list(pending.items()):
            plan = cfg.plans[name]
            if end <= until and confirm[plan.confirm] and plan.enabled and name not in opened:
                enter(name, plan, end, price)
                del pending[name]
            elif end >= until:
                del pending[name]
        if end % DAY == 0:
            history = [x for x in daily if x["opened"] < end]
            if not history or history[-1]["opened"] != end - DAY:
                raise QuoteUnavailable()
            hits = daily_rules(history)[0]
            monday = datetime.fromtimestamp(end, timezone.utc).weekday() == 0
            alerts.extend(x for x in hits if x != "周线B1" or monday)
            for name, plan in cfg.plans.items():
                if not plan.enabled or name in opened or plan.rule not in hits:
                    continue
                if end <= state.get("since", {}).get(name, 0):
                    continue
                if plan.confirm == "direct":
                    enter(name, plan, end, price)
                elif name not in pending:
                    pending[name] = end + plan.hours * 3600
        selected = [x for x in alerts if x in cfg.watch]
        if selected:
            emit(f"{local(end)} 收盘信号 · " + "、".join(selected), cfg.signals, end)
        state["cursor"] = end
    check(current)
    today = now.astimezone(CN)
    hour, minute = map(int, cfg.time.split(":"))
    scheduled = int(today.replace(hour=hour, minute=minute, second=0, microsecond=0).timestamp())
    key = today.date().isoformat()
    if cfg.brief and state.get("brief_day") != key and state["brief_since"] <= scheduled <= stamp:
        messages.insert(0, summary(cfg, state, daily, current["close"]))
        state["brief_day"] = key
    state.update(checked=stamp, price=current["close"], error=None)
    if messages:
        text = "## ETH 模拟监测 · " + local(stamp) + "\n\n" + "\n\n".join(messages)
        event = AlertTriggerRecord(target=SYMBOL, data_source="binance", reason="ETH 飞书汇总")
        session.add(event)
        session.flush()
        state.setdefault("outbox", []).append(dict(text=text, trigger=event.id, attempt=0, due=stamp))


def deliver(db, now):
    from src.notification_sender.feishu_sender import FeishuSender

    stamp = int(now.timestamp())
    with db.get_session() as session:
        record = session.get(EthMonitor, 1)
        if not record or not record.settings["enabled"]:
            return
        state = deepcopy(record.state)
        queue = state.get("outbox", [])
        if not queue or queue[0]["due"] > stamp:
            return
        msg = queue[0]
        msg["attempt"] += 1
        msg["due"] = stamp + 300
        record.state = state
        session.commit()
    try:
        success = FeishuSender(get_config()).send_to_feishu(msg["text"], timeout_seconds=15)
    except Exception:
        logger.exception("ETH Feishu delivery failed")
        success = False
    with db.get_session() as session:
        record = session.get(EthMonitor, 1)
        state = deepcopy(record.state)
        retry = not success and msg["attempt"] < 3
        session.add(AlertNotificationRecord(trigger_id=msg["trigger"], channel="feishu", success=success,
                                            attempt=msg["attempt"], retryable=retry,
                                            error_code=None if success else "eth_send_failed"))
        if not retry and state.get("outbox") and state["outbox"][0]["trigger"] == msg["trigger"]:
            state["outbox"].pop(0)
        state["delivery"] = dict(at=stamp, success=success, retry=retry)
        record.state = state
        session.commit()


def tick():
    if not _worker.acquire(False):
        return
    try:
        db = get_db()
        now = datetime.now(timezone.utc)
        stamp = int(now.timestamp())
        with db.get_session() as session:
            record = session.get(EthMonitor, 1)
            if not record or not record.settings["enabled"]:
                return
            cfg = Settings(**record.settings)
            state = deepcopy(record.state)
            version = record.version
        local_now = now.astimezone(CN)
        brief = cfg.brief and state.get("brief_day") != local_now.date().isoformat() and (
            local_now.strftime("%H:%M") == cfg.time)
        boundary = stamp // FOUR * FOUR
        due = state.get("checked", 0) // 300 < stamp // 300 or brief or state.get("error")
        if (stamp >= boundary + 60 or brief) and (due or state["cursor"] < boundary):
            try:
                four, current = market(db, "4h", now)
                daily, _ = market(db, "1d", now)
                with db.get_session() as session:
                    record = session.get(EthMonitor, 1)
                    if record.version != version:
                        return
                    advance(session, state, cfg, daily, four, current, now)
                    record.state = state
                    session.commit()
            except Exception:
                logger.exception("ETH monitoring cycle failed")
                with db.get_session() as session:
                    record = session.get(EthMonitor, 1)
                    if record.version == version:
                        record.state = {**record.state, "error": "行情或计算异常，等待重试"}
                        session.commit()
        deliver(db, now)
    finally:
        _worker.release()


def status(db):
    with db.get_session() as session:
        record = session.get(EthMonitor, 1)
        cfg = Settings(**record.settings) if record else Settings()
        state = record.state if record else {}
        trades = [r.data for r in session.scalars(select(CryptoPaperTrade).where(
            CryptoPaperTrade.closed.isnot(None)).order_by(CryptoPaperTrade.closed))]
    stats = {}
    for name in cfg.plans:
        equity = high = 1
        drawdown = wins = count = 0
        for t in trades:
            if t["name"] != name:
                continue
            equity *= 1 + t["profit"] * t["plan"]["size"] / 10000
            high = max(high, equity)
            drawdown = min(drawdown, equity / high - 1)
            count += 1
            wins += int(t["profit"] > 0)
        stats[name] = dict(count=count, win=wins / count * 100 if count else None,
                           profit=(equity - 1) * 100, drawdown=drawdown * 100)
    return dict(settings=cfg.model_dump(), rules=RULES, stats=stats, trades=trades[::-1],
                state={k: v for k, v in state.items() if k not in ("outbox", "since")},
                feishu=is_feishu_static_configured(get_config()))
