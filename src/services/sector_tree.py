"""Tongdaxin sector hierarchy tree (parent/children via directory key prefixes).

Builds the drill-down tree for the money-flow detail panel: a level-1 board
like 电子 exposes 半导体 / 元器件 / 光学光电子 as clickable children. The tree is
derived from tdxzs3.cfg, where a parent key equals the child key without its
last two characters, and is cached per day.
"""
import io
import json
import logging
import zipfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from src.config import get_config

from data_provider.tdx_sectors import KINDS as _TDX_KINDS

logger = logging.getLogger(__name__)

TREE_KINDS = ("industry", "concept")


def _cache_path(kind: str) -> Path:
    path = Path(get_config().database_path).parent / "cache" / "sector_board_tree"
    path.mkdir(parents=True, exist_ok=True)
    return path / f"{kind}.json"


def _directory_lines() -> list[str]:
    """Fetch tdxzs3.cfg over the pytdx report-file channel."""
    from pytdx.config.hosts import hq_hosts
    from pytdx.hq import TdxHq_API

    from data_provider.pytdx_fetcher import _parse_hosts_from_env
    from data_provider.tdx_sectors import _download

    hosts = _parse_hosts_from_env() or [(ip, port) for label, ip, port in hq_hosts if "主站Z" in label]
    for ip, port in hosts:
        api = TdxHq_API(raise_exception=True)
        try:
            api.connect(ip, port, time_out=5)
            with zipfile.ZipFile(io.BytesIO(_download(api, "zhb.zip"))) as cfg:
                return cfg.read("tdxzs3.cfg").decode("gbk").splitlines()
        except Exception as exc:
            logger.warning("TDX tree node failed: %s", exc)
        finally:
            api.disconnect()
    raise RuntimeError("No TDX directory available")


def _parse(lines: list[str]) -> dict[str, dict]:
    boards = {}
    for line in lines:
        parts = line.split("|")
        if len(parts) < 6 or _TDX_KINDS.get(parts[2]) not in TREE_KINDS:
            continue
        boards[parts[1]] = dict(code=parts[1], name=parts[0], kind=_TDX_KINDS[parts[2]], key=parts[5])
    return boards


def build(lines: list[str], kind: str) -> dict:
    """Nest boards of one kind by key prefix; unmatched parents become roots."""
    boards = {code: b for code, b in _parse(lines).items() if b["kind"] == kind}
    by_key = {b["key"]: b for b in boards.values()}
    nodes = {code: dict(code=code, name=b["name"], kind=kind, children=[]) for code, b in boards.items()}
    roots: list[dict] = []
    for code, board in boards.items():
        parent = by_key.get(board["key"][:-2])
        if parent and parent["code"] != code and parent["code"] in nodes:
            nodes[parent["code"]]["children"].append(nodes[code])
        else:
            roots.append(nodes[code])

    def order(node: dict) -> dict:
        node["children"] = [order(child) for child in sorted(node["children"], key=lambda n: n["code"])]
        return node

    items = [order(node) for node in sorted(roots, key=lambda n: n["code"])]
    return {"items": items, "count": len(boards)}


def tree(kind: str) -> dict:
    """Daily-cached hierarchy tree for one sector kind."""
    if kind not in TREE_KINDS:
        raise ValueError(f"Unsupported sector kind: {kind}")
    path = _cache_path(kind)
    day = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
    if path.exists():
        try:
            data = json.loads(path.read_text())
            if data.get("day") == day:
                return data
        except (OSError, json.JSONDecodeError):
            pass
    data = dict(day=day, **build(_directory_lines(), kind))
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False))
    temp.replace(path)
    return data


def depths(kind: str) -> dict[str, int]:
    """Board code → 0-based hierarchy depth (0 = level-1 root)."""
    out: dict[str, int] = {}

    def walk(nodes: list[dict], depth: int) -> None:
        for node in nodes:
            out[node["code"]] = depth
            walk(node.get("children") or [], depth + 1)

    walk(tree(kind).get("items") or [], 0)
    return out
