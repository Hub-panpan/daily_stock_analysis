"""Completed-session index refresh, shared by the API worker and market review."""
import logging
import threading
from datetime import datetime, timedelta, timezone

from src.config import get_config
from src.core.trading_calendar import get_effective_trading_date
from src.storage import DatabaseManager, IndexBoardUpdateState, StockDaily
from sqlalchemy import select

logger = logging.getLogger(__name__)
FULL_MARKET_NOTIFICATION_STATE_KEY = "full_market_daily_notification"


def _format_full_market_daily_message(result):
    """Build the short Feishu completion notice for one completed session."""
    elapsed = float(result.get("elapsed_seconds") or 0)
    minutes, seconds = divmod(int(round(elapsed)), 60)
    duration = f"{minutes} 分 {seconds} 秒" if minutes else f"{seconds} 秒"
    quality = result.get("quality")
    details = []
    if quality:
        details = [
            f"- 近五日复查：ETF {quality['etfs']} 只，补齐 {quality['inserted']} 条，修复 {quality['corrected']} 条",
            f"- 待核实：{quality['pending']} 只（缺日线 {quality['missing']} 条，量价异常 {quality['invalid']} 条）",
        ]
    return "\n".join([
        "# 📊 全市场日线更新完成",
        "",
        f"- 交易日：{result.get('target') or '未知'}",
        f"- 待更新：{int(result.get('total') or 0)} 只",
        f"- 更新成功：{int(result.get('updated') or 0)} 只",
        f"- 写入记录：{int(result.get('inserted') or 0)} 条",
        f"- 更新失败：{int(result.get('failed') or 0)} 只",
        *details,
        f"- 耗时：{duration}",
    ])


def _notify_full_market_daily_completion(result, *, config, db=None):
    """Send one Feishu completion notice per target trading session."""
    if not getattr(config, "full_market_daily_notify_enabled", False):
        return False
    if result.get("status") != "completed" or not result.get("target"):
        return False

    target = datetime.fromisoformat(str(result["target"])).date()
    return _notify_stage(FULL_MARKET_NOTIFICATION_STATE_KEY, target,
                         _format_full_market_daily_message(result), db)


def _notify_stage(key, target, message, db):
    db = db or DatabaseManager.get_instance()
    with db.get_session() as session:
        state = session.get(IndexBoardUpdateState, key)
        if state and state.completed_target and state.completed_target >= target:
            return False

    from src.notification import NotificationChannel, NotificationService

    notifier = NotificationService()
    if NotificationChannel.FEISHU not in notifier.get_available_channels():
        logger.warning("Full-market daily completion notice skipped: Feishu channel unavailable")
        return False
    if not notifier.send_to_feishu(message):
        logger.warning("Full-market daily completion notice failed target=%s", target)
        return False

    def mark_sent(session):
        state = session.get(IndexBoardUpdateState, key)
        state = state or IndexBoardUpdateState(key=key)
        state.completed_target = target
        state.last_attempt = datetime.now(timezone.utc).replace(tzinfo=None)
        state.error = None
        session.add(state)

    db._run_write_transaction("record full-market daily notification", mark_sent)
    logger.info("Full-market daily completion notice sent target=%s", target)
    return True


def ensure_indices_current(db=None, *, target=None, force=False):
    from src.services.index_board_service import CATALOG, IndexBoardService
    db = db or DatabaseManager.get_instance()
    service = IndexBoardService(db)
    target = target or get_effective_trading_date('cn')
    outcomes = {}
    for key, (code, _) in CATALOG.items():
        if code is None:
            continue
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        def claim(session):
            state = session.get(IndexBoardUpdateState, key)
            has_target = session.scalar(select(StockDaily.id).where(StockDaily.code == code, StockDaily.date == target).limit(1)) is not None
            if not force and state:
                if state.completed_target and state.completed_target >= target and has_target:
                    return {'status': 'current', 'target': str(target)}
                if state.last_attempt and now - state.last_attempt < timedelta(minutes=30):
                    return {'status': 'retry_later', 'target': str(target), 'error': state.error}
            state = state or IndexBoardUpdateState(key=key)
            state.last_attempt = now
            session.add(state)
            return None
        skipped = db._run_write_transaction('claim index refresh attempt', claim)
        if skipped:
            outcomes[key] = skipped
            continue
        error = None
        try:
            refreshed = service.refresh(key, completed_target=target)
            # A non-empty response isn't sufficient: the completed target session must exist.
            available = bool(refreshed.get('target_returned') and db.get_data_range(code, target, target))
            if not available:
                error = '数据源尚未覆盖目标交易日'
        except Exception as exc:
            available = False
            error = str(exc)[:300]
            logger.warning('Index board update failed key=%s error_type=%s', key, type(exc).__name__)
        def finish(session):
            state = session.get(IndexBoardUpdateState, key)
            if available:
                state.completed_target = target
            state.error = error
        db._run_write_transaction('record index refresh outcome', finish)
        outcomes[key] = {'status': 'updated' if available else 'stale', 'target': str(target), 'error': error}
    return outcomes


class IndexBoardUpdateWorker:
    """Refresh completed-session indices, then the local full-market daily ledger."""
    def __init__(self, config_provider=get_config):
        self.config_provider = config_provider
        self.stopped = threading.Event()
        self.thread = None
        self.last_rules = None

    def run_once(self):
        config = self.config_provider()
        outcomes = {}
        if getattr(config, 'index_board_auto_update_enabled', False):
            outcomes['indices'] = ensure_indices_current()
        if getattr(config, 'full_market_daily_auto_update_enabled', False):
            from src.services.full_market_daily_updates import ensure_full_market_daily_current

            outcomes['full_market_daily'] = ensure_full_market_daily_current()
            result = outcomes["full_market_daily"]
            try:
                if result["status"] == "failed" and getattr(config, "full_market_daily_notify_enabled", False):
                    target = datetime.fromisoformat(result["target"]).date()
                    _notify_stage("daily_error", target, f"{target} 全市场日线更新失败，请检查行情任务", None)
                else:
                    _notify_full_market_daily_completion(result, config=config)
            except Exception:
                logger.exception("Daily notification failed")
            if result.get("target") and result["status"] in {"current", "completed"}:
                from time import monotonic
                day = datetime.fromisoformat(str(result["target"])).date()
                if (result.get("inserted") or not self.last_rules or self.last_rules[0] != day
                        or monotonic() - self.last_rules[1] >= 1800):
                    try:
                        from src.services.rule_close import run_close
                        run_close(day, config, DatabaseManager.get_instance())
                    except Exception:
                        logger.exception("Rule close failed")
                    self.last_rules = (day, monotonic())
            try:
                from src.services.etf_board import auto_update
                auto_update()
            except Exception:
                logger.warning("ETF snapshots unavailable", exc_info=True)
        return outcomes

    def start(self):
        def loop():
            while not self.stopped.is_set():
                try:
                    self.run_once()
                except Exception:
                    logger.exception('Index board update check failed')
                self.stopped.wait(60)
        self.thread = threading.Thread(target=loop, name='index-board-update', daemon=True)
        self.thread.start()

    def stop(self):
        self.stopped.set()
        if self.thread:
            self.thread.join(timeout=1)
