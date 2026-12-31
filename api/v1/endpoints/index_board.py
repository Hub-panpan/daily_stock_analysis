"""Index board endpoints use the application's existing authentication boundary."""
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from datetime import date
from src.services.index_board_service import CATALOG, IndexBoardService

router = APIRouter()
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
def history(key: Key, period: Literal["daily", "weekly", "monthly"] = "daily", window: Window = "1y"):
    return IndexBoardService().read(key, period, window)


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
