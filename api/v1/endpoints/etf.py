"""ETF board on the local trading ledger."""
from datetime import date
import logging
from fastapi import APIRouter, Depends, HTTPException, Query

from api.deps import get_database_manager
from src.services import etf_board as service, etf_heat

router = APIRouter()
logger = logging.getLogger(__name__)


def target(day):
    latest = service.get_effective_trading_date("cn")
    if day and day > latest:
        raise HTTPException(422, "请选择已完成的交易日")
    return day or latest


def validate(code):
    names = {row["market"].lower() + row["code"] for row in service.load_etf_names() if row["code"] == code}
    if not names:
        raise HTTPException(404, "未找到 ETF")
    return list(names)


@router.get("")
def board(day: date | None = None, period: int = Query(1, ge=1, le=20), db=Depends(get_database_manager)):
    try:
        result = service.board(db, target(day), period)
        result["rankings"] = etf_heat.rankings(day)
        return result
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/refresh")
def refresh(day: date | None = None, period: int = Query(1, ge=1, le=20), db=Depends(get_database_manager)):
    try:
        selected = target(day)
        errors = service.refresh(selected, period + 1, force=True)
        errors.extend(service.supplement(db, selected, force=True))
        # THS only serves current attention, even when refreshing an older ledger day.
        failed = etf_heat.refresh()
        return {"errors": errors + failed, "heat_failed": failed}
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/components/search")
def search(q: str = Query(min_length=2, max_length=32)):
    matches = []
    count = 0
    for row in service.load_etf_names():
        data = service.read("holdings_" + row["code"])
        if not data.get("items"):
            continue
        count += 1
        if any(q in item["code"] or q in item["name"] for item in data["items"]):
            matches.append(row["code"])
    return {"codes": matches, "coverage": count}


@router.get("/{code}/flow")
def flow(code: str, day: date, db=Depends(get_database_manager)):
    names = validate(code)
    try:
        days = service.sessions(target(day), 21)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return service.trajectory(code, days, *service._inputs(db, days, names))


@router.get("/{code}/components")
def holdings(code: str):
    validate(code)
    try:
        return service.components(code, target(None))
    except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
        logger.warning("ETF component query failed for %s", code, exc_info=True)
        raise HTTPException(502, "成分数据暂不可用") from exc
