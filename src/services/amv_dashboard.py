"""Read daily snapshots and keep manual previews separate from the paper ledger."""
import json
import logging
import sqlite3
from contextlib import closing
from datetime import datetime
from threading import Lock, Thread

from src.services import amv_rotation as engine

logger = logging.getLogger(__name__)
_lock = Lock()
_jobs = {}


def history(config):
    with closing(engine.journal(config)) as db:
        return [dict(day=r["day"], state=r["state"], report=r["report"],
                     data=json.loads(r["snapshot"]) if r["snapshot"] else None)
                for r in db.execute("SELECT * FROM rotation WHERE pool=? ORDER BY day DESC",
                                    (config.amv_rotation_group,))]


def overview(config):
    group = config.amv_rotation_group
    with _lock:
        preview = dict(_jobs.get(group, {}))
    return dict(group=group, times=config.schedule_times,
                enabled=bool(group and config.schedule_enabled and config.schedule_analysis_scope == "market"),
                initial=engine.INITIAL, history=history(config) if group else [], preview=preview)


def _run(config, job):
    try:
        with closing(sqlite3.connect(config.database_path)) as db:
            day = db.execute("SELECT MAX(date) FROM market_series_daily WHERE series_key='amv' AND date<=?",
                             (str(datetime.now(engine.CN).date()),)).fetchone()[0]
        if not day:
            raise ValueError("Missing AMV history")
        previous = next((r["data"] for r in history(config) if r["day"] < day and r["data"]), {})
        result = engine.snapshot(config, day, previous)
        report = engine.render(result, config.amv_rotation_group)
        with _lock:
            job.update(data=json.loads(json.dumps(result, allow_nan=False)), report=report, state="interpreting")
        try:
            summary = engine.interpret(config, result, report)
        except Exception:
            logger.exception("Manual rotation commentary unavailable")
            summary = ""
        with _lock:
            job.update(state="done", report=report + (summary or "\nAI解读暂不可用"))
    except Exception:
        logger.exception("Manual rotation preview failed")
        with _lock:
            job.update(state="failed")


def preview(config):
    group = config.amv_rotation_group
    if not group:
        raise ValueError("AMV_ROTATION_GROUP")
    with _lock:
        if _jobs.get(group, {}).get("state") not in ("loading", "interpreting"):
            job = {"state": "loading"}
            _jobs[group] = job
            Thread(target=_run, args=(config, job), daemon=True, name="amv-preview").start()
    return overview(config)
