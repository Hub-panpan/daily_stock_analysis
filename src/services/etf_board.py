"""Dated ETF snapshots. Missing shares must never become zero subscriptions."""
import io
import json
import logging
import math
import re
import threading
from datetime import date, timedelta
from time import monotonic
from types import SimpleNamespace
from uuid import uuid4
from zipfile import BadZipFile

import requests
from lxml.etree import LxmlError
from sqlalchemy import select

from src.core.trading_calendar import get_trading_dates, get_effective_trading_date
from src.services.etf_name_service import etf_name_path, load_etf_names
from src.services.stock_index_remote_service import _atomic_write
from src.storage import ScreeningRun, StockDaily, StockCorporateAction

logger = logging.getLogger(__name__)
_lock = threading.Lock()
_write_lock = threading.Lock()
_attempt = {}
_sse = "https://www.sse.com.cn/"
_szse = "https://www.szse.cn/"


def _path(key):
    return etf_name_path().parent / "etf_board" / (key + ".json")


def read(key):
    try:
        return json.loads(_path(key).read_bytes())
    except FileNotFoundError:
        return {}
    except (ValueError, OSError):
        logger.warning("ETF snapshot unreadable: %s", key)
        return {}


def write(key, values):
    if not values:
        raise ValueError("Empty ETF snapshot")
    with _write_lock:
        _atomic_write(_path(key), json.dumps(values, ensure_ascii=False, allow_nan=False).encode())


def sessions(day, n):
    calendar = get_trading_dates("cn", day - timedelta(days=2 * n + 16), day)
    if calendar is None or len(calendar) < n or calendar[-1].date() != day:
        raise ValueError("请选择有效交易日")
    return list(calendar.strftime("%Y-%m-%d")[-n:])


def _get(url, ref, **params):
    response = requests.get(url, params=params, headers={"Referer": ref}, timeout=(4, 12))
    response.raise_for_status()
    return response


def _sh(sql, soa=False, **params):
    url = "https://query.sse.com.cn/" + ("commonSoaQuery.do" if soa else "commonQuery.do")
    return _get(url, _sse, sqlId=sql, isPagination="true",
                **{"pageHelp.pageSize": 10000, "pageHelp.pageNo": 1}, **params).json()["result"]


def _sz(catalog, **params):
    from openpyxl import load_workbook
    response = _get(_szse + "api/report/ShowReport", _szse, CATALOGID=catalog,
                    SHOWTYPE="xlsx", TABKEY="tab1", **params)
    book = load_workbook(io.BytesIO(response.content), read_only=True, data_only=True)
    try:
        sheet = book.active
        sheet.reset_dimensions()
        rows = sheet.values
        fields = next(rows)
        return [dict(zip(fields, row)) for row in rows]
    finally:
        book.close()


def _positive(value):
    try:
        num = float(str(value).replace(",", ""))
        return num if math.isfinite(num) and num > 0 else None
    except ValueError:
        return None


def fetch_sh(day):
    rows = _sh("COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L", STAT_DATE=day)
    return {row["SEC_CODE"]: round(shares * 10000) for row in rows if row["STAT_DATE"] == day
            and (shares := _positive(row["TOT_VOL"]))}


def fetch_nav(day):
    raw = _get(f"https://fund.10jqka.com.cn/data/Net/info/ETF_rate_desc_{day}_0_1_9999_0_0_0_jsonp_g.html",
               "https://fund.10jqka.com.cn/").text.strip()
    payload = json.loads(raw[2:-1])["data"]
    if payload["info"]["star"] != day:
        raise ValueError("Unexpected NAV date")
    return {row["code"]: nav for row in payload["data"].values() if (nav := _positive(row["net"]))}


def fetch_sz(days):
    grouped = {day: {} for day in days}
    for row in _sz("fund_jjgm", txtStart=days[0], txtEnd=days[-1]):
        day = row["日期"]
        if day in grouped and (shares := _positive(row["基金规模(份)"])):
            grouped[day][str(row["基金代码"]).strip()] = shares
    for day, data in grouped.items():
        if data:
            write("sz" + day, data)
    if not all(grouped.values()):
        raise ValueError("Incomplete SZSE share history")


def fetch_sh_indices():
    items = {row["fundCode"]: [row["INDEX_CODE"].strip(), row["INDEX_NAME"].strip()]
             for row in _sh("FUND_LIST", True, fundType="00") if row.get("INDEX_CODE") and row.get("INDEX_NAME")}
    write("sh_indices", items)


def fetch_sz_indices():
    items = {str(row["证券代码"]).strip(): [str(row["拟合指数"]).strip(), ""]
             for row in _sz("1945") if row.get("拟合指数")}
    write("sz_indices", items)


def _adequate(snapshot, previous):
    return bool(snapshot) and len(snapshot) >= .95 * len(previous)


def refresh(day, n=2, force=False):
    days = sessions(day, n)
    errors = []
    with _lock:
        def attempt(key, fn):
            if force or not _path(key).exists():
                try:
                    fn()
                except (requests.RequestException, ValueError, TypeError, KeyError, OSError, RuntimeError,
                        BadZipFile, StopIteration, IndexError):
                    logger.warning("ETF update failed: %s", key, exc_info=True)
                    errors.append(key)

        def pending(key, i):
            return force or not _adequate(read(key + days[i]), read(key + days[i - 1]) if i else {})

        missing = [d for i, d in enumerate(days) if pending("sz", i)]
        if missing:
            attempt("update_sz" + missing[0], lambda: fetch_sz(missing))
        for i in reversed(range(len(days))):
            d = days[i]
            for key, fetch in (("sh", fetch_sh), ("nav", fetch_nav)):
                if pending(key, i):
                    attempt("update_" + key + d, lambda: write(key + d, fetch(d)))
        for key, fetch in (("sh_indices", fetch_sh_indices), ("sz_indices", fetch_sz_indices)):
            if _path(key).exists() and date.fromtimestamp(_path(key).stat().st_mtime) < day:
                attempt("update_" + key, fetch)
            else:
                attempt(key, fetch)
    return errors


def auto_update():
    from src.services.rule_screening_service import RULE_NAMES, RuleScreeningService
    from src.storage import get_db
    day = get_effective_trading_date("cn")
    if monotonic() - _attempt.get(day, -3601) < 3600:
        return
    _attempt.clear()
    _attempt[day] = monotonic()
    db = get_db()
    now = day.isoformat()
    run = screen(db, now)
    if not run or run.get("failed"):
        with db.get_session() as session:
            ready = session.scalar(select(StockDaily.id).where(
                StockDaily.date == day, StockDaily.canonical_id.in_([r["market"].lower() + r["code"] for r in load_etf_names()])).limit(1))
        if ready:
            request = SimpleNamespace(scope="local_etf", rules=list(RULE_NAMES), match="any", as_of=day)
            RuleScreeningService(db).screen(request, [], uuid4().hex, lambda *_: None)
    refresh(day, 3)
    supplement(db, day)


def category(name):
    for label, pattern in (
        ("货币", "货币|快线|添益|日利|现金(?!流)|快钱|日日鑫|天天金|鹏华添利|招商财富宝"),
        ("债券", "债|城投|政金|国开|同业存单|短融|信用融"),
        ("商品", "黄金(?!股|产业)|原油|豆粕|商品|有色金属期货|白银期货|能源化工期货"),
        ("跨境", "跨境|港股|恒生|港通|纳指|纳斯达克|标普|美国|日本|日经|德国|法国|欧洲|东南亚|沙特|韩国|中概|越南|新加坡|海外|全球"),
        ("增强", "增强"),
        ("策略", "红利|价值|低波|动量|质量|等权|高股息|自由现金流|基本面|策略|回购"),
        ("宽基", r"^(沪深300|上证(50|180|380|综指)|中证(A?50|A?100|A?500|1000|2000|800)|创业板(指|50)?|科创(板)?(50|100|200)|科创创业50|双创50|深证(成指|100)|北证50|国证2000|A500|A50|A100)(ETF|指数)"),
    ):
        if re.search(pattern, name):
            return label
    return "行业/主题"


def index_map():
    items = read("sh_indices")
    for code, (raw, _) in read("sz_indices").items():
        parts = raw.split(maxsplit=1)
        if parts and parts[0] not in {"-", "--", "无", "None"}:
            items[code] = [parts[0], parts[1] if len(parts) > 1 else ""]
    names = {**read("cni"), **read("csi")}
    names.update({k: n for k, n in items.values() if re.search("[一-龥]", n)})
    return {code: (key, name if re.search("[一-龥]", name) else names.get(key, name))
            for code, (key, name) in items.items()}


def screen(db, day):
    from src.services.rule_screening_service import RULE_NAMES
    with db.get_session() as session:
        query = select(ScreeningRun.result_json).where(
            ScreeningRun.market == "rule_local", ScreeningRun.result_json.contains(day)
        ).order_by(ScreeningRun.id.desc())
        for raw in session.scalars(query):
            run = json.loads(raw)
            if (run.get("scope") == "local_etf" and run.get("as_of") == day and run.get("match") == "any"
                    and set(run.get("rules", [])) == set(RULE_NAMES)):
                return run
    return None


def _inputs(db, days, names):
    quotes = {}
    turnover = read("turnover" + days[-1])
    with db.get_session() as session:
        query = select(StockDaily.canonical_id, StockDaily.date, StockDaily.close, StockDaily.pct_chg,
                       StockDaily.amount, StockDaily.data_source).where(
            StockDaily.date.between(date.fromisoformat(days[0]), date.fromisoformat(days[-1])),
            StockDaily.canonical_id.in_(names), StockDaily.close > 0).order_by(StockDaily.updated_at, StockDaily.id)
        events = {(a.code, str(a.effective_date)): (a.split_ratio, a.price_step)
                  for a in session.scalars(select(StockCorporateAction).where(
                      StockCorporateAction.effective_date.between(date.fromisoformat(days[0]),
                                                                  date.fromisoformat(days[-1]))))}
        for identity, day, close, change, amount, source in session.execute(query):
            if math.isfinite(close):
                key = identity[2:], str(day)
                amount = _positive(amount)
                extra = turnover.get(identity) if str(day) == days[-1] else None
                amount_source = source
                if not amount and extra and math.isclose(extra["close"], close, abs_tol=.00001):
                    amount = _positive(extra["amount"])
                    amount_source = extra["source"]
                quotes[key] = (close, change if change is not None and math.isfinite(change) else None,
                               amount, amount_source, source)
    shares = {d: {**read("sh" + d), **read("sz" + d)} for d in days}
    navs = {d: {**read("em_nav" + d), **read("nav" + d)} for d in days}
    # Money-market feeds may publish income per 10k units in the NAV column.
    money = {r["code"] for r in load_etf_names() if category(r["name"]) == "货币"}
    for values in navs.values():
        for code in money:
            values.pop(code, None)
    return quotes, shares, navs, events


def trajectory(code, days, quotes, shares, navs, events=None):
    rows = []
    for prev, day in zip(days, days[1:]):
        before, after = shares[prev].get(code), shares[day].get(code)
        close = quotes.get((code, day), (None,))[0]
        nav = navs[day].get(code)
        price = nav or close
        split = (events or {}).get((code, day), (1., 1.))[0]
        delta = round(after - before * split) if before and after else None
        rows.append(dict(date=day, shares=after, split=split, delta=delta, nav=nav,
                         flow=delta * price if price and delta is not None else None,
                         scale=after * price if after and price else None))
    return rows


def _fund_window(day, period, names):
    """Use a single uninterrupted window for the entire ranking, never future shares."""
    markets = {identity[:2] for identity in names}
    if not markets:
        return []
    files = _path("").parent.glob(min(markets) + "????-??-??.json")
    first = min((p.stem[2:] for p in files if p.stem[2:] <= day.isoformat()), default=None)
    if not first:
        return []
    calendar = get_trading_dates("cn", date.fromisoformat(first), day)
    if calendar is None:
        return []
    days = list(calendar.strftime("%Y-%m-%d"))
    streak = 0
    current = {m: read(m + days[-1]) for m in markets} if days else {}
    for i in reversed(range(len(days))):
        previous = {m: read(m + days[i - 1]) if i else {} for m in markets}
        valid = all(_adequate(current[m], previous[m]) for m in markets)
        streak = streak + 1 if valid else 0
        if streak == period + 1:
            return days[i:i + period + 1]
        current = previous
    return []


def board(db, day, period):
    from src.services.rule_screening_service import RULE_NAMES
    days = sessions(day, period + 1)
    names = {item["market"].lower() + item["code"]: item["name"] for item in load_etf_names()}
    fund_days = _fund_window(day, period, names)
    quotes, shares, navs, events = _inputs(db, sorted(set(days + fund_days)), names)
    run = screen(db, days[-1])
    hits = {row["code"]: row["rules"] for row in run["results"]} if run else {}
    indices = index_map()
    rotation = _rotation(days[-1])
    sectors = _sectors(days[-1])
    primary = read("nav" + days[-1])
    rows = []
    for identity, name in names.items():
        code = identity[2:]
        current = quotes.get((code, days[-1]))
        if not current:
            continue
        history = trajectory(code, fund_days, quotes, shares, navs, events)
        complete = bool(history) and all(row["flow"] is not None for row in history)
        net = sum(row["flow"] for row in history) if complete else None
        old = quotes.get((code, days[0]))
        factor = math.prod(events.get((code, d), (1., 1.))[1] for d in days[1:])
        change = current[1] if period == 1 else (100 * (current[0] * factor / old[0] - 1) if old else None)
        nav = navs[days[-1]].get(code)
        key, index = indices.get(code, ("", ""))
        label = theme(name, index)
        rows.append(dict(code=code, name=name, category=category(name), close=current[0], change=change,
                         nav=nav, premium=100 * (current[0] / nav - 1) if nav else None,
                         nav_source=("同花顺" if code in primary else "天天基金") if nav else None,
                         amount_source=current[3], quote_source=current[4], adjusted=factor != 1,
                         theme=label, sector=sectors.get(label), rotation=rotation.get(code),
                         amount=current[2], scale=history[-1]["scale"] if history else None,
                         flow=net, index=key, benchmark=index,
                         estimated=any(not r["nav"] for r in history), hits=hits.get(code, [])))
    return dict(date=days[-1], fund_date=fund_days[-1] if fund_days else None,
                latest=get_effective_trading_date("cn"), total=len(names), rows=rows,
                rules=RULE_NAMES, screened=bool(run), failed=run["failed"] if run else None,
                insufficient=run["insufficient"] if run else None)


def components(code, day):
    key = "holdings_" + code
    cached = read(key)
    if cached.get("checked") == str(date.today()) and cached.get("session") == str(day):
        return cached
    if code.startswith("5"):
        try:
            info = _sh("COMMON_SSE_CP_JJLB_ETFJJGK_GGSGSHQD_JBXX_C", FUNDID2=code)
            if info and str(info[0].get("TRADING_DAY")) == day.strftime("%Y%m%d"):
                records = _sh("COMMON_SSE_CP_JJLB_ETFJJGK_GGSGSHQD_COMPONENT_C", FUNDID2=code)
                items = [{"code": x["INSTRUMENT_ID"].strip(), "name": x["INSTRUMENT_NAME"]}
                         for x in records or [] if x.get("INSTRUMENT_ID") and x.get("INSTRUMENT_NAME")]
                if items:
                    result = dict(source="上交所申赎清单", date=str(day), checked=str(date.today()), session=str(day), items=items)
                    write(key, result)
                    return result
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            logger.warning("SSE basket unavailable for %s, trying disclosed holdings", code)
    from lxml import html
    response = _get("https://fundf10.eastmoney.com/FundArchivesDatas.aspx",
                    "https://fundf10.eastmoney.com/", type="jjcc", code=code, topline=10)
    doc = html.fromstring(response.content.decode("utf-8"))
    dates = doc.xpath("//h4//font/text()")
    items = []
    for row in doc.xpath("(//table)[1]/tbody/tr"):
        values = [cell.text_content().strip() for cell in row.xpath("./td")]
        if len(values) >= 7 and values[1] and values[2]:
            items.append(dict(code=values[1], name=values[2], weight=_positive(values[-3].rstrip("%"))))
    result = dict(source="天天基金定期披露重仓股", date=dates[0] if dates else None,
                  checked=str(date.today()), session=str(day), items=items)
    if items:
        write(key, result)
    return result


def supplement(db, day, force=False):
    """Refresh independent caches without overwriting exchange or primary quote data."""
    from src.services import etf_sources
    stamp = day.isoformat()
    names = {r["market"].lower() + r["code"] for r in load_etf_names()}
    errors = []
    if not names:
        return errors

    def update(key, fn):
        try:
            fn()
        except (OSError, ValueError, TypeError, KeyError, IndexError, BadZipFile, StopIteration, LxmlError,
                requests.RequestException) as exc:
            errors.append(key)
            logger.warning("ETF supplement %s failed: %s", key, exc)

    def catalog(provider):
        values = etf_sources.index_names(provider)
        if not _adequate(values, read(provider)):
            raise ValueError("Incomplete index names")
        write(provider, values)

    def navs():
        for dt, values in etf_sources.eastmoney_navs({s[2:] for s in names}).items():
            if date.fromisoformat(dt) <= day and values:
                write("em_nav" + dt, {**read("em_nav" + dt), **values})

    def turnover():
        quotes, _, _ = _inputs(db, [stamp], names)
        cache = read("turnover" + stamp)
        missing = {s: q[0] for s in sorted(names) if (q := quotes.get((s[2:], stamp))) and not q[2]}
        if missing:
            fetched = etf_sources.amounts(missing, stamp)
            if fetched:
                write("turnover" + stamp, {**cache, **fetched})
            if len(fetched) < len(missing):
                errors.append("turnover")

    with _lock:
        update("turnover", turnover)
        if force or not _path("em_nav" + stamp).exists():
            update("em_nav", navs)
        for key in ("cni", "csi"):
            path = _path(key)
            if force or not path.exists() or (day - date.fromtimestamp(path.stat().st_mtime)).days >= 7:
                update(key, lambda: catalog(key))
    return errors


def _rotation(day):
    import sqlite3
    from contextlib import closing
    from pathlib import Path
    from src.config import get_config
    config = get_config()
    path = Path(config.database_path).with_suffix(".rotation.sqlite3")
    if not path.is_file():
        return {}
    try:
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as conn:
            row = conn.execute("SELECT snapshot FROM rotation WHERE pool=? AND day=?",
                               (config.amv_rotation_group, day)).fetchone()
            if row and row[0]:
                return {r["code"]: {k: r.get(k) for k in ("rank", "corr20", "corr60")}
                        for r in json.loads(row[0])["rows"] if r.get("rank")}
    except (sqlite3.Error, ValueError, TypeError, KeyError) as exc:
        logger.warning("ETF rotation overview unavailable: %s", exc)
    return {}


def _sectors(day):
    from src.services.sector_scan import read as sector_read
    try:
        state = sector_read("summary")
        if day not in state["days"]:
            return {}
        return {b["name"]: dict(code=b["code"], kind=b["kind"], name=b["name"],
                                ready=bool(b["start"] and b["start"] <= day),
                                signals=[e["signal"] for e in b["events"] if e["day"] == day])
                for b in state["results"] if b["kind"] in ("industry", "concept")}
    except (OSError, KeyError, ValueError, BadZipFile):
        return {}


_THEMES = (
    ("半导体设备", "半导体设备|半导体材料设备"), ("芯片", "芯片"), ("半导体", "半导体"),
    ("人工智能", "人工智能"), ("云计算", "云计算"), ("通信设备", "通信设备|通信ETF"),
    ("机器人", "机器人"), ("工业母机", "机床|工业母机"), ("电网设备", "电网设备|智能电网"),
    ("光伏", "光伏"), ("创新药", "创新药"), ("煤炭", "煤炭"), ("电力", "电力公用事业|电力ETF"),
    ("化工", "化工"), ("有色", "有色"), ("证券", "证券公司|证券ETF|券商"),
    ("银行", "银行"), ("医疗", "医疗"), ("医药", "医药"), ("军工", "军工"),
    ("新能源车", "新能源汽车|新能源车"), ("新能源", "新能源"), ("黄金", "黄金"),
    ("红利", "红利"), ("专精特新", "专精特新"), ("软件", "软件"), ("消费", "消费"),
)


def theme(name, benchmark):
    for text in (benchmark, name):
        for label, pattern in _THEMES:
            if re.search(pattern, text):
                return label
    return ""
