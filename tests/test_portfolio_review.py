from datetime import date

from src.services.portfolio_review_service import PortfolioReviewService
from src.storage import DatabaseManager, PortfolioAccount, PortfolioCorporateAction, PortfolioTrade


def test_review_uses_existing_ledger_and_fifo_with_split(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'reviews.db'}")
    with db.get_session() as session:
        account = PortfolioAccount(name="测试账户", market="cn", base_currency="CNY")
        session.add(account)
        session.flush()
        for day, side, quantity, price, fee in [
            (1, "buy", 10, 20, 2), (4, "sell", 5, 12, 1),
            (5, "sell", 15, 12, 1), (6, "buy", 3, 13, 0),
        ]:
            session.add(PortfolioTrade(account_id=account.id, symbol="600519", market="cn",
                                       currency="CNY", trade_date=date(2026, 5, day), side=side,
                                       quantity=quantity, price=price, fee=fee))
        session.add(PortfolioCorporateAction(account_id=account.id, symbol="600519", market="cn",
                                             currency="CNY", effective_date=date(2026, 5, 3),
                                             action_type="split_adjustment", split_ratio=2))
        session.commit()
    service = PortfolioReviewService(db)
    opened, closed = service.list()
    assert service._find(opened["id"])["cost_history"] == {date(2026, 5, 6): 13}
    assert opened["quantity"] == 3 and opened["closed"] is None
    assert closed["realized"] == 36 and closed["closed"] == date(2026, 5, 5)
    assert closed["buy_count"] == 1 and closed["sell_count"] == 2
    service.save(closed["id"], {"note": "先减仓再清仓"})
    detail = service.detail(closed["id"], "daily")
    assert detail["review"] == {"note": "先减仓再清仓"}
    assert len(detail["trades"]) == 3 and detail["unrealized"] is None
    history = service._find(closed["id"])["cost_history"]
    assert history == {date(2026, 5, 1): 20.2, date(2026, 5, 3): 10.1,
                       date(2026, 5, 4): (202 - 59) / 15, date(2026, 5, 5): None}


def test_quarterly_review_preserves_missing_amount():
    from src.services.index_board_service import aggregate_bars

    bars = [dict(date=day, open=1, high=3, low=1, close=2, volume=10, amount=amount)
            for day, amount in [("2026-01-05", 10), ("2026-03-31", None), ("2026-04-01", 20)]]
    first, second = aggregate_bars(bars, "quarterly")
    assert first["period_end"] == "2026-03-31" and first["amount"] is None
    assert first["volume"] == 20 and second["amount"] == 20


def test_review_chart_includes_six_calendar_months(tmp_path):
    import pandas as pd

    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'chart.db'}")
    with db.get_session() as session:
        account = PortfolioAccount(name="测试账户", market="cn", base_currency="CNY")
        session.add(account)
        session.flush()
        session.add(PortfolioTrade(account_id=account.id, symbol="600519", market="cn",
                                   currency="CNY", trade_date=date(2023, 8, 31), side="buy",
                                   quantity=10, price=20, fee=0))
        session.commit()
    bars = [dict(date=day, open=20, high=21, low=19, close=20, volume=100)
            for day in ("2023-02-27", "2023-02-28", "2023-08-31")]
    db.save_daily_data(pd.DataFrame(bars), "600519", data_source="test", canonical_id="sh600519")
    service = PortfolioReviewService(db)
    detail = service.detail(service.list()[0]["id"], "daily")
    assert [bar["date"] for bar in detail["bars"]] == ["2023-02-28", "2023-08-31"]
    assert [bar["unit_cost"] for bar in detail["bars"]] == [None, 20]
    assert detail["opened"] == date(2023, 8, 31)


def test_review_net_cost_tracks_dividends_and_negative_cost(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path / 'net.db'}")
    with db.get_session() as session:
        account = PortfolioAccount(name="复盘测试", market="cn", base_currency="CNY")
        session.add(account)
        session.flush()
        asset = dict(account_id=account.id, symbol="512690", market="cn", currency="CNY")
        session.add(PortfolioTrade(**asset, trade_date=date(2025, 9, 1), side="buy",
                                   quantity=1000, price=1, fee=1))
        session.add(PortfolioCorporateAction(**asset, effective_date=date(2025, 9, 2),
                                             action_type="cash_dividend", cash_dividend_per_share=.01))
        session.add(PortfolioTrade(**asset, trade_date=date(2025, 9, 3), side="sell",
                                   quantity=900, price=1.2, fee=1, tax=1))
        session.commit()
    service = PortfolioReviewService(db)
    cycle = service._find(service.list()[0]["id"])
    assert cycle["cost_history"] == {date(2025, 9, 1): 1.001, date(2025, 9, 2): .991,
                                     date(2025, 9, 3): -.87}
