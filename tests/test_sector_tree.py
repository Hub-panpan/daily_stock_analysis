"""Sector hierarchy tree builder tests."""
from src.services.sector_tree import build

# 模拟 tdxzs3.cfg 片段：name|code|group|...|key
LINES = [
    "电子|881318|12|x|x|X40",
    "半导体|881319|12|x|x|X4001",
    "半导体材料|881320|12|x|x|X400101",
    "半导体设备|881321|12|x|x|X400102",
    "煤炭|881001|12|x|x|T31",
    "煤炭开采|881002|12|x|x|T3101",
    "孤儿板块|881999|12|x|x|Z9999",
    "机器人概念|881100|4|x|x|G01",
]


def _find(nodes, name):
    for node in nodes:
        if node["name"] == name:
            return node
        hit = _find(node["children"], name)
        if hit:
            return hit
    return None


def test_build_nests_by_key_prefix():
    data = build(LINES, "industry")
    assert data["count"] == 7
    roots = {node["name"]: node for node in data["items"]}
    # 孤儿板块与一级根都出现在 roots
    assert "孤儿板块" in roots and "电子" in roots
    sem = _find(data["items"], "半导体")
    assert sem is not None
    assert sorted(c["name"] for c in sem["children"]) == ["半导体材料", "半导体设备"]


def test_build_filters_by_kind():
    data = build(LINES, "concept")
    assert data["count"] == 1
    assert data["items"][0]["name"] == "机器人概念"


def test_build_sorts_children_by_code():
    data = build(LINES, "industry")
    sem = _find(data["items"], "半导体")
    codes = [c["code"] for c in sem["children"]]
    assert codes == sorted(codes)
