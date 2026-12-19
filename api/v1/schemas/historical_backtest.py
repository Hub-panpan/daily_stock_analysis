"""Contracts for candidate-pool historical simulations."""
from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, FiniteFloat, model_validator


class ProfitTarget(BaseModel):
    gain: FiniteFloat = Field(gt=0, le=1000)
    portion: FiniteFloat = Field(gt=0, le=100)


class SellCondition(BaseModel):
    group: Literal[0, 1, 2, 3] = 0
    ma_period: int = Field(default=20, ge=2, le=250)


class LineExit(SellCondition):
    line: Literal["white", "yellow", "ma10", "ma20", "ma60", "ma"]
    below: FiniteFloat = Field(default=0, ge=0, lt=100)


class Reduction(SellCondition):
    kind: Literal["didi", "brick_green", "s1", "white", "yellow", "ma10", "ma20", "ma60", "ma", "profit_to_loss", "drawdown"]
    portion: FiniteFloat = Field(default=100, gt=0, le=100)
    after_profit: bool = False
    below: FiniteFloat = Field(default=0, ge=0, lt=100)
    drawdown: FiniteFloat = Field(default=5, gt=0, lt=100)


class B1Parameters(BaseModel):
    j: FiniteFloat | None = Field(default=None, ge=-200, le=200)
    volume_ratio: FiniteFloat | None = Field(default=None, gt=0, le=100)
    touch_white: bool = False
    touch_yellow: bool = False


class EntryCondition(BaseModel):
    kind: Literal["rule", "indicator"]
    key: str = Field(min_length=1, max_length=32)
    operator: Literal["gt", "lt", "gte", "lte", "cross_up", "cross_down"] = "gt"
    value: FiniteFloat | str = 0
    parameters: B1Parameters | None = None


class EntryGroup(BaseModel):
    join: Literal["all", "any"] = "all"
    conditions: list[EntryCondition] = Field(min_length=1, max_length=12)


class ExitRules(BaseModel):
    trigger: Literal["touch", "close"] = "touch"
    stop_loss_group: Literal[0, 1, 2, 3] = 0
    stop_groups: dict[int, Literal["all", "any"]] = Field(default_factory=dict)
    reduction_groups: dict[int, Literal["all", "any"]] = Field(default_factory=dict)
    stop_loss: FiniteFloat | None = Field(default=None, gt=0, lt=100)
    stop_lines: list[LineExit] = Field(default_factory=list, max_length=5)
    stop_join: Literal["all", "any"] = "any"
    take_profit: list[ProfitTarget] = Field(default_factory=list, max_length=10)
    reductions: list[Reduction] = Field(default_factory=list, max_length=12)
    reduction_join: Literal["all", "any"] = "any"

    @model_validator(mode="after")
    def validate_targets(self):
        levels = [target.gain for target in self.take_profit]
        if levels != sorted(set(levels)) or sum(target.portion for target in self.take_profit) > 100 + 1e-9:
            raise ValueError("止盈涨幅须严格递增，卖出比例合计最多 100%")
        return self


class LabExit(ExitRules):
    name: str = Field(min_length=1, max_length=40)


class ExecutionCosts(BaseModel):
    conservative: bool = True
    force_close: bool = False
    sell_bps: FiniteFloat | None = Field(default=None, ge=0, le=100)
    tax_bps: FiniteFloat = Field(default=0, ge=0, le=100)
    slip_bps: FiniteFloat = Field(default=0, ge=0, le=100)


class HistoricalBacktestRequest(ExitRules):
    codes: list[str] = Field(min_length=1, max_length=10)
    asset: Literal["stock", "etf"] = "stock"
    start: date
    end: date
    entry_join: Literal["all", "any"] = "any"
    entry_groups: list[EntryGroup] = Field(min_length=1, max_length=8)
    market: Literal["any", "bull", "bear"] = "any"
    entry: Literal["close", "next_open"] = "next_open"
    max_hold: int | None = Field(default=None, ge=1, le=1300)
    force_close: bool = True
    fee_bps: FiniteFloat = Field(default=0, ge=0, le=100)

    @model_validator(mode="after")
    def validate_configuration(self):
        try:
            earliest = self.end.replace(year=self.end.year - 5)
        except ValueError:
            if self.end.year <= 5:
                raise ValueError("结束日期无效") from None
            earliest = self.end.replace(year=self.end.year - 5, day=28)
        if not earliest <= self.start <= self.end:
            raise ValueError("回测区间须按日期顺序且最长五年")
        return self
