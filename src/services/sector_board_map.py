"""Map Eastmoney/Sina board names onto local Tongdaxin sector boards.

The money-flow ranking comes from Eastmoney/Sina classifications while the
sector strategies (B1/B2) run on Tongdaxin boards, so the detail panel needs a
name-based bridge. Matching tiers: exact name, suffix-normalized name, manual
alias, then containment lookup. When several boards match, the finer 881-series
industry is preferred over the legacy 880-series.
"""
import logging
import re
import threading
import time

logger = logging.getLogger(__name__)

_STOP = ("概念", "行业", "板块", "制造", "服务", "生产", "及")
_CACHE_TTL = 300
_cache: tuple[float, tuple[dict, dict]] | None = None
_cache_lock = threading.Lock()
ALIASES = {
    # Sina/EM -> TDX, only confident pairs
    "金融参股": "参股金融",
    "风能": "风电",
    "智能机器": "机器人概念",
    "军工航天": "航天航空",
    "飞机制造": "航天航空",
    "印染": "纺织服装",
    "发电设备": "电力设备",
    "机械行业": "机械设备",
    "电子器件": "元器件",
    "建筑建材": "建筑材料",
    "服装鞋类": "纺织服装",
    "物资外贸": "贸易",
    "商业百货": "一般零售",
    "印刷包装": "包装印刷",
}


def _norm(name: str) -> str:
    name = re.sub(r"[ⅠⅡⅢⅣⅤ]", "", name)
    name = re.sub(r"[（(].*?[)）]", "", name)
    for word in _STOP:
        name = name.replace(word, "")
    return name.replace(" ", "").strip()


def _catalog() -> list[dict]:
    from src.services.sector_scan import read

    return (read("summary").get("catalog") or [])


def _prefer(boards: list[dict]) -> dict | None:
    """881-series (fine industry) beats legacy 880-series on ties."""
    if not boards:
        return None
    for board in boards:
        if board["code"].startswith("881"):
            return board
    return boards[0]


def _index() -> tuple[dict[str, list[dict]], dict[str, list[dict]]]:
    """Name indexes over the scan catalog, cached for a few minutes."""
    global _cache
    with _cache_lock:
        if _cache and time.monotonic() - _cache[0] < _CACHE_TTL:
            return _cache[1]
        boards = _catalog()
        exact: dict[str, list[dict]] = {}
        loose: dict[str, list[dict]] = {}
        for board in boards:
            exact.setdefault(board["name"], []).append(board)
            loose.setdefault(_norm(board["name"]), []).append(board)
        _cache = (time.monotonic(), (exact, loose))
        return exact, loose


def resolve(name: str, kind: str) -> dict | None:
    """Resolve an Eastmoney/Sina board name to a Tongdaxin board, or None."""
    if not name:
        return None
    try:
        exact, loose = _index()
    except Exception as exc:
        logger.info("Sector board catalog unavailable: %s", exc)
        return None
    alias = ALIASES.get(name)
    for candidate, match_kind in (
        (name, kind),
        (alias, kind) if alias else (None, kind),
        (_norm(name), kind),
        (alias and _norm(alias), kind),
    ):
        if not candidate:
            continue
        hits = [b for b in exact.get(candidate, []) if b["kind"] == match_kind] \
            or [b for b in loose.get(candidate, []) if b["kind"] == match_kind] \
            or [b for b in loose.get(candidate, [])]
        found = _prefer(hits)
        if found:
            return dict(code=found["code"], name=found["name"], kind=found["kind"])
    # containment tier: long-enough cores only, kind-first
    core = _norm(alias or name)
    if len(core) >= 3:
        for boards in (loose, exact):
            hits = [b for key, group in boards.items() if core in key or key in core
                    for b in group]
            ranked = sorted(hits, key=lambda b: (b["kind"] != kind, b["kind"] == "region"))
            if ranked and (ranked[0]["kind"] == kind or not any(b["kind"] == kind for b in ranked)):
                return dict(code=ranked[0]["code"], name=ranked[0]["name"], kind=ranked[0]["kind"])
    return None
