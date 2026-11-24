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
    assert opened["quantity"] == 3 and opened["closed"] is None
    assert closed["realized"] == 36 and closed["closed"] == date(2026, 5, 5)
    assert closed["buy_count"] == 1 and closed["sell_count"] == 2
    service.save(closed["id"], {"note": "先减仓再清仓"})
    detail = service.detail(closed["id"], "daily")
    assert detail["review"] == {"note": "先减仓再清仓"}
    assert len(detail["trades"]) == 3 and detail["unrealized"] is None
