"""Read position cycles from the portfolio ledger and save review annotations."""
import json
from collections import defaultdict

from datetime import timedelta
from fractions import Fraction

from dateutil.relativedelta import relativedelta
from sqlalchemy import select

from src.core.trading_calendar import get_market_now
from src.repositories.portfolio_repo import PortfolioRepository
from src.services.portfolio_service import PortfolioService
from src.services.stock_diagnosis_service import StockDiagnosisService
from src.services.watchlist_observation_service import WatchlistObservationService
from src.storage import DatabaseManager, PortfolioReviewTemplate, PortfolioTradeReview


def _record_cycle_cost(cycle, day, position):
    """Review tracks net cash invested per unit independently of FIFO accounting."""
    quantity = sum(lot["remaining_quantity"] for lot in position)
    net = cycle["buy_amount"] - cycle["sell_amount"] - cycle["dividends"]
    cycle["cost_history"][day] = net / quantity if quantity else None


class PortfolioReviewService:
    def __init__(self, db=None):
        self.db = db or DatabaseManager.get_instance()
        self.portfolio = PortfolioService(PortfolioRepository(self.db))
        self.observations = WatchlistObservationService(self.db)

    def _cycles(self, account):
        today = get_market_now(account.market).date()
        repo = self.portfolio.repo
        events = [(row.effective_date, 0, row.id, row) for row in repo.list_corporate_actions(account.id, as_of=today)]
        events += [(row.trade_date, 1, row.id, row) for row in repo.list_trades(account.id, as_of=today)]
        lots = defaultdict(list)
        active = {}
        cycles = []
        for day, kind, _, row in sorted(events, key=lambda event: event[:3]):
            symbol = self.portfolio._normalize_symbol_for_position(row.symbol)
            key = (symbol, row.market, row.currency)
            position = lots[key]
            if kind == 0:
                if key not in active:
                    continue
                if row.action_type == "split_adjustment":
                    self.portfolio._split_fifo_lots(position, row.split_ratio)
                elif row.action_type == "cash_dividend":
                    shares = sum(lot["remaining_quantity"] for lot in position)
                    active[key]["dividends"] += shares * row.cash_dividend_per_share
                else:
                    continue
                active[key]["last_event"] = day
                _record_cycle_cost(active[key], day, position)
                continue
            quantity, price = row.quantity, row.price
            gross = quantity * price
            fees = (row.fee or 0) + (row.tax or 0)
            if row.side == "buy":
                if not position:
                    active[key] = {
                        "id": row.id, "account_id": account.id, "account_name": account.name,
                        "_anchor": row.created_at.isoformat() if row.created_at else day.isoformat(),
                        "code": symbol, "currency": row.currency, "opened": day, "closed": None,
                        "buy_amount": 0.0, "sell_amount": 0.0, "realized": 0.0,
                        "dividends": 0.0, "fees": 0.0, "trades": [], "cost_history": {},
                    }
                    cycles.append(active[key])
                cycle = active[key]
                cycle["buy_amount"] += gross + fees
                bought = Fraction(str(quantity))
                purchase = bought * Fraction(str(price)) + Fraction(str(row.fee or 0)) + Fraction(str(row.tax or 0))
                position.append({"remaining_quantity": bought, "legacy_quantity": quantity,
                                 "unit_cost": purchase / bought})
            else:
                cost = self.portfolio._consume_fifo_lots(position, quantity, symbol, day)
                cycle = active[key]
                cycle["sell_amount"] += gross - fees
                cycle["realized"] += gross - fees - cost
                if not position:
                    cycle["closed"] = day
                    del active[key]
            cycle["last_event"] = day
            cycle["fees"] += fees
            cycle["trades"].append({
                "id": row.id, "date": day, "side": row.side, "quantity": quantity, "price": price,
                "amount": gross, "fee": row.fee or 0, "tax": row.tax or 0, "note": row.note,
            })
            cycle["quantity"] = sum(lot["remaining_quantity"] for lot in position)
            cycle["cost"] = sum(lot["remaining_quantity"] * lot["unit_cost"] for lot in position)
            _record_cycle_cost(cycle, day, position)
        for key, cycle in active.items():
            cycle["quantity"] = sum(lot["remaining_quantity"] for lot in lots[key])
            cycle["cost"] = sum(lot["remaining_quantity"] * lot["unit_cost"] for lot in lots[key])
        for cycle in cycles:
            cycle["quantity"] = float(cycle["quantity"])
            cycle["cost"] = float(cycle["cost"])
            cycle["cost_history"] = {d: float(v) if v is not None else None
                                     for d, v in cycle["cost_history"].items()}
            cycle["days"] = max(1, ((cycle["closed"] or today) - cycle["opened"]).days + 1)
            cycle["buy_count"] = sum(trade["side"] == "buy" for trade in cycle["trades"])
            cycle["sell_count"] = len(cycle["trades"]) - cycle["buy_count"]
        return cycles

    def list(self, account_id=None):
        accounts = self.portfolio.repo.list_accounts()
        cycles = [cycle for account in accounts if account_id in (None, account.id)
                  for cycle in self._cycles(account)]
        with self.db.get_session() as session:
            hidden = set()
            for annotation in session.scalars(select(PortfolioTradeReview)):
                payload = json.loads(annotation.payload)
                if payload.get("_hidden") is True:
                    hidden.add((annotation.opening_trade_id, annotation.account_id,
                                annotation.symbol, payload.get("_anchor")))
        cycles = [c for c in cycles if not c["closed"] or
                  (c["id"], c["account_id"], c["code"], c["_anchor"]) not in hidden]
        cycles.sort(key=lambda cycle: (cycle["opened"], cycle["id"]), reverse=True)
        return [{key: value for key, value in row.items() if key not in {"trades", "_anchor", "cost_history"}} for row in cycles]

    def _find(self, review_id):
        from src.storage import PortfolioTrade

        with self.db.get_session() as session:
            trade = session.get(PortfolioTrade, review_id)
            account_id = trade.account_id if trade is not None else None
        if account_id is not None:
            account = self.portfolio.repo.get_account(account_id)
            if account is not None and account.is_active:
                for cycle in self._cycles(account):
                    if cycle["id"] == review_id:
                        return cycle
        raise LookupError("交易轮次不存在或已因流水修正而改变")

    def detail(self, review_id, period, *, signals=False):
        cycle = self._find(review_id)
        until = cycle["closed"] + timedelta(days=14) if cycle["closed"] else None
        quote = self.observations.detail(cycle["code"], period, as_of=until, include_amount=True)
        markers = []
        if signals:
            diagnosis = StockDiagnosisService(self.observations).detail(cycle["code"], "daily", until)
            markers = diagnosis["signals"]["markers"]
        with self.db.get_session() as session:
            annotation = session.get(PortfolioTradeReview, review_id)
            review = json.loads(annotation.payload) if annotation is not None else {}
            if (review.pop("_anchor", None) != cycle["_anchor"] or annotation is None
                    or annotation.account_id != cycle["account_id"] or annotation.symbol != cycle["code"]):
                review = {}
        cycle.pop("_anchor")
        last = quote["close"] if (not cycle["closed"] and quote["date"]
                                  and quote["date"] >= cycle["last_event"]) else None
        chart_start = (cycle["opened"] - relativedelta(months=6)).isoformat()
        chart = [(bar, point) for bar, point in zip(quote["bars"], quote["indicators"])
                 if (bar.get("period_end") or bar["date"]) >= chart_start]
        events = iter(sorted(cycle.pop("cost_history").items()))
        event = next(events, None)
        cost = None
        for bar, _ in chart:
            end = bar.get("period_end") or bar["date"]
            while event and event[0].isoformat() <= end:
                cost = event[1]
                event = next(events, None)
            bar["unit_cost"] = cost
        entry = StockDiagnosisService(self.observations).detail(
            cycle["code"], "daily", cycle["opened"], include_signals=False,
        )
        entry_matches = [rule["name"] for rule in entry["rules"] if rule["status"] == "matched"] \
            if entry["date"] == cycle["opened"] else []
        return {**cycle, "markers": markers, "period": period, "review": review, "entry_matches": entry_matches, "last_price": last, "quote_date": quote["date"],
                "unrealized": last * cycle["quantity"] - cycle["cost"] if last is not None else None,
                "bars": [bar for bar, _ in chart], "indicators": [point for _, point in chart]}

    def save(self, review_id, payload):
        cycle = self._find(review_id)

        def write(session):
            row = session.get(PortfolioTradeReview, review_id)
            if row is None:
                row = PortfolioTradeReview(opening_trade_id=review_id, account_id=cycle["account_id"],
                                           symbol=cycle["code"])
                session.add(row)
            row.account_id = cycle["account_id"]
            row.symbol = cycle["code"]
            row.payload = json.dumps({**payload, "_anchor": cycle["_anchor"]}, ensure_ascii=False)

        self.db._run_write_transaction("save portfolio trade review", write)
        return payload


    def templates(self):
        with self.db.get_session() as session:
            rows = session.scalars(select(PortfolioReviewTemplate).order_by(PortfolioReviewTemplate.id.desc()))
            return [{
                "id": row.id, "kind": row.kind, "account_id": row.account_id, "code": row.symbol,
                "title": row.title, "created_at": row.created_at.isoformat(), **json.loads(row.payload),
            } for row in rows]

    def add_template(self, *, kind, title, account_id, code, plan, stop, rules):
        symbol = None
        if kind == "plan":
            if account_id is None or not self.portfolio.repo.get_account(account_id) or not code:
                raise ValueError("交易计划需要有效账户和股票代码")
            symbol = self.portfolio._normalize_symbol_for_position(code)
            if not symbol:
                raise ValueError("股票代码无效")
            if not plan.strip():
                raise ValueError("请填写计划内容")
        elif not any(rule.strip() for rule in rules):
            raise ValueError("请添加至少一条策略纪律")
        if not title.strip():
            raise ValueError("请填写名称")

        def write(session):
            row = PortfolioReviewTemplate(
                kind=kind, account_id=account_id if kind == "plan" else None, symbol=symbol,
                title=title.strip(), payload=json.dumps(
                    {"plan": plan, "stop": stop, "rules": [rule.strip() for rule in rules if rule.strip()]},
                    ensure_ascii=False,
                ),
            )
            session.add(row)
            session.flush()
            return row.id

        return self.db._run_write_transaction("save portfolio review template", write)
