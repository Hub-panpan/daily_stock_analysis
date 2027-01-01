"""Sector board name mapping (Eastmoney/Sina -> Tongdaxin) tests."""
import pytest

from src.services import sector_board_map as mapper


@pytest.fixture
def catalog(monkeypatch):
    boards = [
        {"kind": "industry", "code": "880301", "name": "煤炭"},
        {"kind": "industry", "code": "881001", "name": "煤炭"},
        {"kind": "industry", "code": "881319", "name": "半导体"},
        {"kind": "industry", "code": "880491", "name": "半导体"},
        {"kind": "concept", "code": "881234", "name": "参股金融"},
        {"kind": "concept", "code": "881235", "name": "风电"},
    ]
    monkeypatch.setattr(mapper, "_catalog", lambda: boards)
    monkeypatch.setattr(mapper, "_cache", None)
    return boards


def test_resolve_prefers_fine_881_series(catalog):
    board = mapper.resolve("煤炭", "industry")
    assert board and board["code"] == "881001" and board["kind"] == "industry"
    assert mapper.resolve("半导体", "industry")["code"] == "881319"


def test_resolve_alias_and_normalization(catalog):
    assert mapper.resolve("金融参股", "concept")["name"] == "参股金融"
    # 880-style suffix boards normalize onto the base name
    assert mapper.resolve("煤炭行业", "industry")["code"] == "881001"


def test_resolve_unknown_returns_none(catalog):
    assert mapper.resolve(" totally unknown board ", "industry") is None
    assert mapper.resolve("", "industry") is None


def test_resolve_survives_catalog_errors(monkeypatch):
    monkeypatch.setattr(mapper, "_catalog", lambda: (_ for _ in ()).throw(OSError("gone")))
    monkeypatch.setattr(mapper, "_cache", None)
    assert mapper.resolve("煤炭", "industry") is None
