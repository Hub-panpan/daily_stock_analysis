"""Index board endpoints use the application's existing authentication boundary."""
import logging
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from datetime import date
from src.services.index_board_service import CATALOG, IndexBoardService

router = APIRouter()
SectorKind = Literal["industry", "concept", "style", "region"]
Key = Literal["sh", "sz", "star50", "growth", "amv"]
Window = Literal["1y", "2y", "5y", "all"]


@router.get("")
def catalog():
    return {"items": [{"key": key, "code": code, "name": name} for key, (code, name) in CATALOG.items()]}


class ImportRequest(BaseModel):
    file: str
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    db_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    allow_revisions: bool = False


@router.get("/imports")
def imports():
    from src.services.market_series_ledger import scan_imports
    return scan_imports()


@router.post("/imports/apply")
def apply_import(request: ImportRequest):
    from src.services.market_series_ledger import candidate_path, import_amv_file
    try:
        return import_amv_file(candidate_path(request.file), allow_revisions=request.allow_revisions,
                               expected_sha=request.sha256, expected_revision=request.db_revision)
    except ValueError as exc:
        raise HTTPException(409, detail=str(exc)) from exc


@router.get("/signals")
def signals(period: Literal['daily', 'weekly', 'monthly'] = 'daily',
            signal_type: Literal['regime_long', 'regime_short', 'trend_golden', 'trend_death', 'brick_green_red', 'brick_blue'] | None = None,
            limit: int = Query(100, ge=1, le=300), as_of: date | None = None,
            from_date: date | None = None, to_date: date | None = None):
    from src.services.market_series_ledger import list_signals
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, detail='开始日期不能晚于结束日期')
    return {'items': list_signals(period=period, signal_type=signal_type, limit=limit, as_of=as_of, from_date=from_date, to_date=to_date)}


@router.get("/{key}")
def history(
    key: Key,
    period: Literal["daily", "weekly", "monthly"] = "daily",
    window: Window = "1y",
    as_of: date | None = None,
):
    """Read a board series; ``as_of`` replays the state frozen at a past date for historical reports."""
    return IndexBoardService().read(key, period, window, as_of=as_of)


@router.post("/{key}/refresh")
def refresh(key: Key, window: Window = "1y"):
    try:
        return IndexBoardService().refresh(key, window)
    except RuntimeError as exc:
        raise HTTPException(409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(502, detail="行情更新失败，可继续查看本地历史") from exc


@router.get("/rotation/overview")
def rotation_overview():
    from src.config import get_config
    from src.services.amv_dashboard import overview
    return overview(get_config())


@router.post("/rotation/preview", status_code=202)
def rotation_preview():
    from src.config import get_config
    from src.services.amv_dashboard import preview
    config = get_config()
    if not config.amv_rotation_group:
        raise HTTPException(409, detail="AMV_ROTATION_GROUP is not configured")
    return preview(config)


@router.get("/sectors/tree")
def sector_tree(kind: Literal["industry", "concept"] = "industry"):
    """Tongdaxin sector hierarchy for drill-down (must precede /sectors/{kind})."""
    from src.services.sector_tree import tree
    try:
        return tree(kind)
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    except Exception as exc:
        logger = logging.getLogger(__name__)
        logger.info("Sector tree unavailable: %s", exc)
        raise HTTPException(502, detail="板块层级暂不可用，可稍后重试") from exc


@router.get("/sectors/stock-boards")
def sector_stock_boards(code: str = Query(pattern=r"^[0-9]{6}$")):
    """Stock's local TDX industry (levelled) and concept boards (must precede /sectors/{kind})."""
    from src.services.sector_moneyflow_self import stock_boards
    try:
        return stock_boards(code)
    except Exception as exc:
        logger = logging.getLogger(__name__)
        logger.info("Stock boards unavailable: %s", exc)
        raise HTTPException(502, detail="板块归属暂不可用，可稍后重试") from exc


@router.get("/sectors/{kind}")
def sector_board(kind: SectorKind, code: str | None = Query(None, pattern=r"^[0-9]{6}$"),
                 scanned: bool = False):
    from src.services.sector_scan import snapshot
    try:
        return snapshot(kind, code)
    except KeyError as exc:
        raise HTTPException(404, detail="Missing or incomplete TDX history") from exc


@router.post("/sectors/scan/start", status_code=202)
def sector_scan_start():
    from src.services.sector_scan import start
    if not start():
        raise HTTPException(409, detail="Scan already running")
    return {"running": True}


@router.get("/sectors/{kind}/report")
def sector_report(kind: SectorKind, day: date | None = None):
    from src.services.sector_scan import report
    try:
        return report(kind, day.isoformat() if day else None)
    except ValueError as exc:
        raise HTTPException(422, detail="Invalid trading day") from exc


@router.get("/sectors/{kind}/moneyflow")
def sector_moneyflow(kind: Literal["industry", "concept"],
                     period: Literal["today", "d5", "d10"] = "today"):
    from src.services.sector_moneyflow import rank
    try:
        return rank(kind, period)
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    except Exception as exc:
        logger = logging.getLogger(__name__)
        logger.info("Sector moneyflow unavailable: %s", exc)
        raise HTTPException(502, detail="资金流数据获取失败，可稍后重试") from exc


@router.get("/sectors/{kind}/moneyflow-self")
def sector_moneyflow_self(kind: Literal["industry", "concept"],
                          period: Literal["today", "d5", "d10"] = "today"):
    """TDX 自算口径：新浪个股资金流按通达信板块聚合，信号与下钻按板块代码原生联动。"""
    from src.services.sector_moneyflow_self import rank
    try:
        return rank(kind, period)
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    except Exception as exc:
        logger = logging.getLogger(__name__)
        logger.info("Self sector moneyflow unavailable: %s", exc)
        raise HTTPException(502, detail="自算资金流数据获取失败，可稍后重试") from exc


@router.get("/sectors/{kind}/members")
def sector_members(kind: SectorKind, code: str = Query(pattern=r"^[0-9]{6}$")):
    from src.services.sector_scan import members
    if not any(item["code"] == code for item in sector_board(kind, None)["items"]):
        raise HTTPException(404, detail="Unknown sector")
    try:
        return members(kind, code)
    except (ValueError, KeyError) as exc:
        raise HTTPException(502, detail="Members unavailable") from exc
