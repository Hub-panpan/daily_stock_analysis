"""Archive closing metrics and warm reusable rule diagnoses after ingestion."""
import logging
from types import SimpleNamespace

from src.core.trading_calendar import get_market_now
from src.services.system_config_service import SystemConfigService
from src.services.index_board_updates import _notify_stage
from src.services.rule_screening_service import RULE_NAMES, RuleScreeningService, closing_universe, market_snapshot, quote_coverage
from src.services.screening.config import _resolve_fallback_snapshot_path, resolve_screening_env
from src.services.screening_service import _resolve_screening_data_dir

logger = logging.getLogger(__name__)


def run_close(day, config, db):
    if get_market_now("cn").date() != day:
        return

    def notify(key, message, failed=False):
        if getattr(config, "full_market_daily_notify_enabled", False):
            try:
                _notify_stage(key + ("_error" if failed else ""), day, f"{day} {message}", db)
            except Exception:
                logger.exception("Rule notification failed stage=%s", key)

    env = resolve_screening_env()
    path = _resolve_fallback_snapshot_path(env, _resolve_screening_data_dir(env))
    try:
        closes = closing_universe(db, day)
        quotes = market_snapshot(db, path, day, refresh=True, closes=closes)
        count = quote_coverage(quotes, closes)
        ok = bool(count) and count >= len(closes) * .99
        status = "已保存" if ok else ("覆盖不足" if count else "缺失")
        notify("rule_quotes", f"个股收盘快照{status} · 总市值、流通市值、换手率齐全且收盘价匹配 "
               f"{count}/{len(closes)} 只 · 待核实 {len(closes)-count} 只", not ok)
    except Exception:
        logger.exception("Closing quote archive failed")
        notify("rule_quotes", "收盘快照保存失败", True)

    lines = []
    failed = False
    for scope, name in (("watchlist", "我的自选"), ("local_etf", "ETF"), ("local", "股票")):
        try:
            codes = SystemConfigService().get_watchlist_snapshot()[0] if scope == "watchlist" else []
            if scope == "watchlist" and not codes:
                lines.append("我的自选为空，已跳过")
                continue
            request = SimpleNamespace(scope=scope, rules=list(RULE_NAMES), match="any", as_of=day)
            result = RuleScreeningService(db).screen(
                request, codes, f"close-{day}-{scope}", lambda *_: None, precompute=True)
            covered = result["evaluated"] + result["insufficient"]
            failed |= not covered or bool(result["failed"]) or not result.get("saved", True)
            lines.append(f"{name} 入库覆盖 {covered}/{result['total']} · 命中 {result['candidate_count']} · "
                         f"指标不足 {result['insufficient']} · 缺行情 {result['no_quote']} · 失败 {result['failed']}")
        except Exception:
            logger.exception("Daily rules failed scope=%s", scope)
            failed = True
            lines.append(f"{name} 计算或入库失败")
    notify("rule_results", "战法" + ("存在异常" if failed else "已入库") + "\n" + "\n".join(lines), failed)
