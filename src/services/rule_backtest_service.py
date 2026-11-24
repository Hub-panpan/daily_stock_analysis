"""Single-symbol, long-only event replay over completed local candles."""
from src.services.rule_screening_service import RULE_NAMES
from src.services.stock_diagnosis_service import evaluate_historical_rule
from src.services.watchlist_observation_service import WatchlistObservationService


class RuleBacktestService:
    def __init__(self, observations=None):
        self.observations = observations or WatchlistObservationService()

    def run(self, *, code, rule, start, end, hold_days, fee_bps):
        detail = self.observations.detail(code, "daily", as_of=end)
        bars = detail["bars"]
        lines = detail["indicators"]
        first_day = start.isoformat()
        fee = fee_bps / 10_000
        trades = []
        evaluated = insufficient = incomplete = overlap = 0
        last_exit = -1
        equity = peak = 1.0
        drawdown = 0.0

        for index, signal in enumerate(bars):
            if signal["date"] < first_day:
                continue
            result = evaluate_historical_rule(RULE_NAMES[rule], bars[:index + 1], lines[:index + 1])
            if result["status"] in {"insufficient", "unverified"}:
                insufficient += 1
                continue
            evaluated += 1
            if result["status"] != "matched":
                continue
            entry_index = index + 1
            exit_index = index + hold_days
            if entry_index <= last_exit:
                overlap += 1
                continue
            if exit_index >= len(bars):
                incomplete += 1
                continue
            entry, exit_bar = bars[entry_index], bars[exit_index]
            net = exit_bar["close"] * (1 - fee) / (entry["open"] * (1 + fee)) - 1
            equity *= 1 + net
            peak = max(peak, equity)
            drawdown = max(drawdown, 1 - equity / peak)
            trades.append({
                "signal_date": signal["date"], "entry_date": entry["date"], "entry_price": entry["open"],
                "exit_date": exit_bar["date"], "exit_price": exit_bar["close"], "return_pct": net * 100,
            })
            last_exit = exit_index

        return {
            "code": code, "rule": rule, "start": start, "end": end,
            "first_available": bars[0]["date"] if bars else None,
            "last_available": bars[-1]["date"] if bars else None,
            "evaluated": evaluated, "insufficient": insufficient,
            "incomplete_signals": incomplete, "overlap_signals": overlap,
            "trade_count": len(trades), "return_pct": (equity - 1) * 100 if trades else None,
            "win_rate": 100 * sum(trade["return_pct"] > 0 for trade in trades) / len(trades) if trades else None,
            "closed_drawdown_pct": drawdown * 100 if trades else None, "trades": trades,
        }
