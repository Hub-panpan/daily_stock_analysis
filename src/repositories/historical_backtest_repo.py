"""Local history for completed candidate-pool simulations."""
import json
from datetime import timezone

from sqlalchemy import select, delete
from sqlalchemy.orm import defer

from src.storage import HistoricalBacktestRun


class HistoricalBacktestRepository:
    def __init__(self, db):
        self.db = db

    @staticmethod
    def _summary(row):
        return {
            "scope": json.loads(row.config_json).get("scope"),
            "id": row.id, "codes": json.loads(row.codes), "start": row.start, "end": row.end,
            "created_at": row.created_at.replace(tzinfo=timezone.utc).isoformat(),
        }

    def delete(self, run_id):
        return self.db._run_write_transaction("delete backtest run", lambda session: session.execute(
            delete(HistoricalBacktestRun).where(HistoricalBacktestRun.id == run_id)).rowcount)

    def save(self, config, result):
        def write(session):
            row = HistoricalBacktestRun(
                codes=json.dumps(config.codes if hasattr(config, "codes") else [config.code]), start=config.start, end=config.end,
                config_json=config.model_dump_json(), result_json=json.dumps(result, allow_nan=False),
            )
            session.add(row)
            session.flush()
            return self._summary(row)

        return self.db._run_write_transaction("save historical backtest", write)

    def list(self, limit, offset):
        with self.db.get_session() as session:
            rows = session.scalars(select(HistoricalBacktestRun).options(defer(HistoricalBacktestRun.result_json)).order_by(
                HistoricalBacktestRun.id.desc()).limit(limit).offset(offset))
            return [self._summary(row) for row in rows]

    def get(self, run_id):
        with self.db.get_session() as session:
            row = session.get(HistoricalBacktestRun, run_id)
            if row is None:
                return None
            return {**self._summary(row), "config": json.loads(row.config_json), "result": json.loads(row.result_json)}
