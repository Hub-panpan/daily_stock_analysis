# -*- coding: utf-8 -*-
"""Structured Market Light snapshot schema."""

from __future__ import annotations

from typing import Any, Literal, Mapping

from pydantic import BaseModel, Field


MarketRegion = Literal["cn", "hk", "us", "jp", "kr"]
MarketLightStatus = Literal["green", "yellow", "red"]
MarketLightDataQuality = Literal["ok", "partial", "unavailable"]
MARKET_LIGHT_REGIONS = frozenset(("cn", "hk", "us"))


def market_review_history_score(
    region: str, snapshots: Mapping[str, Any] | None
) -> int | None:
    """Return a complete, single-market score saved with the review."""
    if region not in MARKET_LIGHT_REGIONS or not isinstance(snapshots, Mapping):
        return None
    snapshot = snapshots.get(region)
    if not isinstance(snapshot, Mapping) or snapshot.get("data_quality") != "ok":
        return None
    dimensions = snapshot.get("dimensions")
    if not isinstance(dimensions, Mapping) or not all(
        isinstance(dimensions.get(name), Mapping)
        and dimensions[name].get("available") is True
        for name in ("breadth", "index", "limit")
    ):
        return None
    score = snapshot.get("score")
    return score if isinstance(score, int) and not isinstance(score, bool) and 0 <= score <= 100 else None


class MarketLightDimension(BaseModel):
    """A single Market Light scoring dimension."""

    score: int = Field(ge=0, le=100)
    available: bool


class MarketLightDimensions(BaseModel):
    """Canonical Market Light dimension scores."""

    breadth: MarketLightDimension
    index: MarketLightDimension
    limit: MarketLightDimension


class MarketLightQuoteCoverage(BaseModel):
    """Equity quotes accepted from the local market roster."""

    received: int = Field(ge=0)
    expected: int = Field(gt=0)


class MarketLightSnapshot(BaseModel):
    """Structured Market Light snapshot persisted and consumed by alerts."""

    region: MarketRegion
    trade_date: str
    status: MarketLightStatus
    score: int = Field(ge=0, le=100)
    label: str
    temperature_label: str
    reasons: list[str]
    guidance: str
    dimensions: MarketLightDimensions
    data_quality: MarketLightDataQuality
    quote_coverage: MarketLightQuoteCoverage | None = None
