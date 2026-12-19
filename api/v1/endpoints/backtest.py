# -*- coding: utf-8 -*-
"""Backtest endpoints."""

from __future__ import annotations

import logging
import uuid
from datetime import date
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, FiniteFloat

from api.deps import get_database_manager, get_system_config_service
from src.services.task_queue import get_task_queue
from src.services.batch_rule_backtest import run_batch
from data_provider.base import _is_etf_code
from src.core.trading_calendar import get_effective_trading_date
from api.v1.endpoints.stocks import _validate_and_normalize_stock_code
from api.v1.schemas.backtest import (
    BacktestRunRequest,
    BacktestRunResponse,
    BacktestResultItem,
    BacktestResultsResponse,
    PerformanceMetrics,
)
from api.v1.schemas.common import ErrorResponse
from api.v1.schemas.historical_backtest import EntryGroup, ExecutionCosts, HistoricalBacktestRequest, LabExit
from src.repositories.historical_backtest_repo import HistoricalBacktestRepository
from src.services.historical_backtest_service import HistoricalBacktestService, INDICATORS, PENDING_RULES, RULE_NAMES
from src.services.backtest_service import BacktestService
from src.storage import DatabaseManager

logger = logging.getLogger(__name__)

router = APIRouter()

BacktestAnalysisPhaseQuery = Literal["premarket", "intraday", "postmarket", "unknown"]



RuleKey = Literal["b1", "b1_loose", "b1_weekly", "b2", "b3", "red_brick", "single_needle"]


class Strategy(BaseModel):
    unlimited: bool = False
    entry: Literal["close", "next_open"] = "next_open"
    entry_join: Literal["all", "any"] = "any"
    entry_groups: list[EntryGroup] = Field(default_factory=list, max_length=8)


def _validate_groups(request):
    for group in request.entry_groups:
        for condition in group.conditions:
            if condition.kind == "rule":
                if condition.key not in RULE_NAMES:
                    name = PENDING_RULES.get(condition.key, condition.key)
                    raise HTTPException(422, detail=f"战法 {name} 尚未支持回测")
            elif condition.key not in INDICATORS or (
                isinstance(condition.value, str) and condition.value not in INDICATORS
            ):
                raise HTTPException(422, detail="存在未知指标")
            if condition.parameters and (condition.kind != "rule" or condition.key not in {"b1", "b1_loose", "b1_weekly"}):
                raise HTTPException(422, detail="该条件不支持 B1 参数")


class LabRequest(BaseModel):
    strategy: Strategy | None = None
    save_run: bool = False


class RuleBacktestRequest(LabRequest):
    code: str = Field(min_length=1, max_length=24)
    rule: RuleKey
    market: Literal["any", "bull", "bear"] = "any"
    include_bars: bool = False
    plan: LabExit | None = None
    costs: ExecutionCosts | None = None
    start: date
    end: date
    hold_days: int = Field(default=5, ge=1, le=1300)
    fee_bps: FiniteFloat = Field(default=0, ge=0, le=100)


@router.get("/rules")
def rule_backtest_options():
    from src.services.rule_screening_service import RULE_NAMES

    rules = {key: value for key, value in RULE_NAMES.items() if key != "bottom_violent_k"}
    return {"rules": rules, "latest_session": get_effective_trading_date("cn")}


@router.post("/rules/run")
def run_rule_backtest(request: RuleBacktestRequest, db=Depends(get_database_manager)):
    from src.services.rule_backtest_service import RuleBacktestService

    if request.start > request.end:
        raise HTTPException(422, detail="开始日期不能晚于结束日期")
    code = _validate_and_normalize_stock_code(request.code)
    if request.strategy:
        _validate_groups(request.strategy)
    params = dict(request)
    params.pop("save_run")
    params["code"] = code
    result = RuleBacktestService().run(**params)
    if request.save_run:
        from fastapi.encoders import jsonable_encoder
        HistoricalBacktestRepository(db).save(request, jsonable_encoder(result))
    return result


class BatchRequest(LabRequest):
    plans: list[LabExit] = Field(default_factory=list, max_length=6)
    costs: ExecutionCosts | None = None
    scope: Literal["watchlist", "custom", "stock", "etf"]
    codes: list[str] = Field(default_factory=list, max_length=500)
    rules: list[RuleKey] = Field(min_length=1, max_length=7)
    periods: list[Annotated[int, Field(ge=1, le=1300)]] = Field(min_length=1, max_length=10)
    start: date
    end: date
    fee_bps: FiniteFloat = Field(default=0, ge=0, le=100)
    market: Literal["any", "bull", "bear"] = "any"


@router.post("/rules/tasks", status_code=202)
def start_batch(request: BatchRequest, db=Depends(get_database_manager),
                config=Depends(get_system_config_service)):
    if request.start > request.end or request.end > get_effective_trading_date("cn"):
        raise HTTPException(422, detail="请选择已完成的交易日期范围")
    if request.strategy:
        _validate_groups(request.strategy)
        if request.strategy.entry_groups and len(request.rules) != 1:
            raise HTTPException(422, detail="组合条件只运行一套买入规则")
    if request.strategy and request.strategy.unlimited and len(request.periods) != 1:
        raise HTTPException(422, detail="不限持有期时只运行一个周期")
    if request.save_run and (not request.plans or not request.costs):
        raise HTTPException(422, detail="保存批量回测需要卖出方案和费用设置")
    codes = []
    if request.scope == "watchlist":
        codes = config.get_watchlist_snapshot()[0]
    elif request.scope == "custom":
        codes = [_validate_and_normalize_stock_code(code) for code in request.codes]
    if request.scope in {"custom", "watchlist"} and not codes:
        raise HTTPException(422, detail="股票池为空")
    queue = get_task_queue()
    task_id = uuid.uuid4().hex

    def execute():
        result = run_batch(db, request, codes, lambda n, msg: queue.update_task_progress(task_id, n, msg))
        if request.save_run:
            HistoricalBacktestRepository(db).save(request.model_copy(update={"codes": codes}), result)
        return result

    queue.submit_background_task(execute, stock_code="batch_rules", stock_name="批量战法回测",
                                 report_type="batch_rules", task_id=task_id, trace_id=task_id)
    return {"task_id": task_id}


def _batch_task(task_id: str):
    task = get_task_queue().get_task(task_id)
    if not task or task.report_type != "batch_rules":
        raise HTTPException(404, detail="回测任务不存在")
    return task


@router.get("/rules/tasks/{task_id}")
def batch_status(task_id: str):
    task = _batch_task(task_id)
    result = None
    if task.status.value == "completed":
        result = {key: value for key, value in task.result.items() if key != "rankings"}
    return dict(status=task.status.value, progress=task.progress, message=task.message,
                error=task.error, result=result)


@router.get("/rules/tasks/{task_id}/ranking")
def batch_ranking(task_id: str, rule: RuleKey, days: int, plan_index: int = 0):
    task = _batch_task(task_id)
    if task.status.value != "completed":
        raise HTTPException(409, detail="回测尚未完成")
    return _ranking(task.result, rule, days, plan_index)


@router.get("/historical/runs/{run_id}/ranking")
def saved_ranking(run_id: int, rule: RuleKey, days: int, plan_index: int = 0, db=Depends(get_database_manager)):
    run = HistoricalBacktestRepository(db).get(run_id)
    if not run:
        raise HTTPException(404, detail="回测记录不存在")
    return _ranking(run["result"], rule, days, plan_index)


def _ranking(result, rule, days, plan_index):
    key = f"{rule}:{days}" + (f":{plan_index}" if plan_index else "")
    items = result.get("rankings", {}).get(key)
    if items is None:
        raise HTTPException(404, detail="未回测该组合")
    keys = ("code", "name", "count", "mean", "win_rate", "payoff")
    return [dict(zip(keys, item)) for item in items]


@router.get("/historical/options")
def historical_options():
    return {**rule_backtest_options(), "pending_rules": PENDING_RULES, "indicators": INDICATORS}


@router.get("/historical/candidates")
def historical_candidates(
    day: date | None = None,
    min_price: FiniteFloat | None = None,
    max_price: FiniteFloat | None = None,
    min_change: FiniteFloat | None = None,
    max_change: FiniteFloat | None = None,
    sort: Literal["price", "change", "amount"] = "amount",
    descending: bool = True,
    limit: int = Query(50, ge=1, le=100),
    db: DatabaseManager = Depends(get_database_manager),
):
    for low, high in ((min_price, max_price), (min_change, max_change)):
        if low is not None and high is not None and low > high:
            raise HTTPException(422, detail="筛选区间的最小值不能超过最大值")
    return HistoricalBacktestService(db).candidates(
        day or get_effective_trading_date("cn"), min_price, max_price, min_change, max_change, sort, descending, limit,
    )


def _validate_historical_config(request, service):
    codes = {}
    for raw in request.codes:
        code = _validate_and_normalize_stock_code(raw)
        if _is_etf_code(code) != (request.asset == "etf"):
            raise HTTPException(422, detail=f"{code} 与所选标的类型不一致")
        codes.setdefault(service.observations.identity(code), code)
    _validate_groups(request)
    return request.model_copy(update={"codes": list(codes.values())})


@router.post("/historical/preview")
def preview_historical_backtest(request: HistoricalBacktestRequest, db: DatabaseManager = Depends(get_database_manager)):
    service = HistoricalBacktestService(db)
    request = _validate_historical_config(request, service)
    result = service.run(request)
    return {"symbols": [{
        "code": row["code"], "signal_dates": row["signal_dates"],
        "entry_dates": [item["entry_date"] for item in row["trades"]] + (
            [row["open_position"]["entry_date"]] if row["open_position"] else []
        ),
        "exit_dates": [fill["date"] for item in row["trades"] for fill in item["fills"]] + (
            [fill["date"] for fill in row["open_position"]["fills"]] if row["open_position"] else []
        ),
        "insufficient": row["insufficient"],
    } for row in result["symbols"]]}


@router.post("/historical/run")
def run_historical_backtest(request: HistoricalBacktestRequest, db: DatabaseManager = Depends(get_database_manager)):
    service = HistoricalBacktestService(db)
    request = _validate_historical_config(request, service)
    result = service.run(request)
    summary = HistoricalBacktestRepository(db).save(request, result)
    return {**summary, "config": request, "result": result}


@router.get("/historical/runs")
def list_historical_backtests(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    db: DatabaseManager = Depends(get_database_manager),
):
    return HistoricalBacktestRepository(db).list(limit, offset)


@router.delete("/historical/runs/{run_id}")
def delete_backtest(run_id: int, db=Depends(get_database_manager)):
    if not HistoricalBacktestRepository(db).delete(run_id):
        raise HTTPException(404, detail="回测记录不存在")
    return {"deleted": run_id}


@router.get("/historical/runs/{run_id}")
def get_historical_backtest(run_id: int, db: DatabaseManager = Depends(get_database_manager)):
    run = HistoricalBacktestRepository(db).get(run_id)
    if run is None:
        raise HTTPException(404, detail="历史回测记录不存在")
    run["result"].pop("rankings", None)
    return run


def _validate_analysis_date_range(
    analysis_date_from: Optional[date],
    analysis_date_to: Optional[date],
) -> None:
    if analysis_date_from and analysis_date_to and analysis_date_from > analysis_date_to:
        raise HTTPException(
            status_code=400,
            detail={
                "error": "invalid_params",
                "message": "analysis_date_from cannot be after analysis_date_to",
            },
        )


@router.post(
    "/run",
    response_model=BacktestRunResponse,
    responses={
        200: {"description": "回测执行完成"},
        400: {"description": "请求参数错误", "model": ErrorResponse},
        500: {"description": "服务器错误", "model": ErrorResponse},
    },
    summary="触发回测",
    description="对历史分析记录进行回测评估，并写入 backtest_results/backtest_summaries",
)
def run_backtest(
    request: BacktestRunRequest,
    db_manager: DatabaseManager = Depends(get_database_manager),
) -> BacktestRunResponse:
    try:
        _validate_analysis_date_range(request.analysis_date_from, request.analysis_date_to)
        service = BacktestService(db_manager)
        stats = service.run_backtest(
            code=request.code,
            force=request.force,
            eval_window_days=request.eval_window_days,
            min_age_days=request.min_age_days,
            analysis_date_from=request.analysis_date_from,
            analysis_date_to=request.analysis_date_to,
            limit=request.limit,
        )
        return BacktestRunResponse(**stats)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "invalid_params", "message": str(exc)},
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Backtest execution failed: {exc}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"回测执行失败: {str(exc)}"},
        )


@router.get(
    "/results",
    response_model=BacktestResultsResponse,
    responses={
        200: {"description": "回测结果列表"},
        400: {"description": "请求参数错误", "model": ErrorResponse},
        500: {"description": "服务器错误", "model": ErrorResponse},
    },
    summary="获取回测结果",
    description="分页获取回测结果，支持按股票代码过滤",
)
def get_backtest_results(
    code: Optional[str] = Query(None, description="股票代码筛选"),
    eval_window_days: Optional[int] = Query(None, ge=1, le=120, description="评估窗口过滤"),
    analysis_date_from: Optional[date] = Query(None, description="分析日期起始（含）"),
    analysis_date_to: Optional[date] = Query(None, description="分析日期结束（含）"),
    analysis_phase: Optional[BacktestAnalysisPhaseQuery] = Query(None, description="分析阶段过滤：premarket/intraday/postmarket/unknown"),
    page: int = Query(1, ge=1, description="页码"),
    limit: int = Query(20, ge=1, le=200, description="每页数量"),
    db_manager: DatabaseManager = Depends(get_database_manager),
) -> BacktestResultsResponse:
    try:
        _validate_analysis_date_range(analysis_date_from, analysis_date_to)
        service = BacktestService(db_manager)
        data = service.get_recent_evaluations(
            code=code,
            eval_window_days=eval_window_days,
            limit=limit,
            page=page,
            analysis_date_from=analysis_date_from,
            analysis_date_to=analysis_date_to,
            analysis_phase=analysis_phase,
        )
        items = [BacktestResultItem(**item) for item in data.get("items", [])]
        return BacktestResultsResponse(
            total=int(data.get("total", 0)),
            page=page,
            limit=limit,
            items=items,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "invalid_params", "message": str(exc)},
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Failed to query backtest results: {exc}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"查询回测结果失败: {str(exc)}"},
        )


@router.get(
    "/performance",
    response_model=PerformanceMetrics,
    responses={
        200: {"description": "整体回测表现"},
        400: {"description": "请求参数错误", "model": ErrorResponse},
        404: {"description": "无回测汇总", "model": ErrorResponse},
        500: {"description": "服务器错误", "model": ErrorResponse},
    },
    summary="获取整体回测表现",
)
def get_overall_performance(
    eval_window_days: Optional[int] = Query(None, ge=1, le=120, description="评估窗口过滤"),
    analysis_date_from: Optional[date] = Query(None, description="分析日期起始（含）"),
    analysis_date_to: Optional[date] = Query(None, description="分析日期结束（含）"),
    analysis_phase: Optional[BacktestAnalysisPhaseQuery] = Query(None, description="分析阶段过滤：premarket/intraday/postmarket/unknown"),
    db_manager: DatabaseManager = Depends(get_database_manager),
) -> PerformanceMetrics:
    try:
        _validate_analysis_date_range(analysis_date_from, analysis_date_to)
        service = BacktestService(db_manager)
        summary = service.get_summary(
            scope="overall",
            code=None,
            eval_window_days=eval_window_days,
            analysis_date_from=analysis_date_from,
            analysis_date_to=analysis_date_to,
            analysis_phase=analysis_phase,
        )
        if summary is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "not_found", "message": "未找到整体回测汇总"},
            )
        return PerformanceMetrics(**summary)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "invalid_params", "message": str(exc)},
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Failed to query overall performance: {exc}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"查询整体表现失败: {str(exc)}"},
        )


@router.get(
    "/performance/{code}",
    response_model=PerformanceMetrics,
    responses={
        200: {"description": "单股回测表现"},
        400: {"description": "请求参数错误", "model": ErrorResponse},
        404: {"description": "无回测汇总", "model": ErrorResponse},
        500: {"description": "服务器错误", "model": ErrorResponse},
    },
    summary="获取单股回测表现",
)
def get_stock_performance(
    code: str,
    eval_window_days: Optional[int] = Query(None, ge=1, le=120, description="评估窗口过滤"),
    analysis_date_from: Optional[date] = Query(None, description="分析日期起始（含）"),
    analysis_date_to: Optional[date] = Query(None, description="分析日期结束（含）"),
    analysis_phase: Optional[BacktestAnalysisPhaseQuery] = Query(None, description="分析阶段过滤：premarket/intraday/postmarket/unknown"),
    db_manager: DatabaseManager = Depends(get_database_manager),
) -> PerformanceMetrics:
    try:
        _validate_analysis_date_range(analysis_date_from, analysis_date_to)
        service = BacktestService(db_manager)
        summary = service.get_summary(
            scope="stock",
            code=code,
            eval_window_days=eval_window_days,
            analysis_date_from=analysis_date_from,
            analysis_date_to=analysis_date_to,
            analysis_phase=analysis_phase,
        )
        if summary is None:
            raise HTTPException(
                status_code=404,
                detail={"error": "not_found", "message": f"未找到 {code} 的回测汇总"},
            )
        return PerformanceMetrics(**summary)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"error": "invalid_params", "message": str(exc)},
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error(f"Failed to query stock performance: {exc}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"查询单股表现失败: {str(exc)}"},
        )
