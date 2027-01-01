from datetime import date, timedelta
import json
import zipfile
from contextlib import nullcontext

from data_provider import tdx_sectors as tdx

import pytest

from src.services import sector_board as board


def history(n):
    return [dict(date=str(date(2024, 1, 1) + timedelta(days=i)), open=100, high=102, low=98,
                 close=100 + i % 2, volume=1000, amount=100000) for i in range(n)]


def test_sector_uses_only_history_available_at_close():
    bars = board.analyze(history(122))
    assert bars[:114] == board.analyze(history(114))
    assert bars[112]["yellow"] is None and bars[113]["yellow"] is not None
    assert bars[1]["change_pct"] == pytest.approx(1)


def test_invalid_volume_rejected():
    rows = history(120)
    rows[-1]["volume"] = 0
    with pytest.raises(ValueError):
        board.analyze(rows)


def test_returns_use_next_open_and_exclude_pending():
    from src.services.sector_scan import study
    rows = [dict(date=str(date(2024, 9, 23) + timedelta(days=i)), open=200, close=100,
                 signals=["B1"] if i <= 1 else []) for i in range(7)]
    rows[2]["open"] = 80
    rows[-1]["signals"] = ["B2"]
    result = study(rows)
    assert result == [dict(day="2024-09-24", signal="B1", returns={"5": 25}),
                      dict(day="2024-09-29", signal="B2", returns={})]


def test_report_scope_and_unavailable(monkeypatch, tmp_path):
    from src.services import sector_scan as scan
    monkeypatch.setattr(scan, "folder", lambda: tmp_path)
    assert scan.report("industry")["total"] == 0
    day = "2026-12-31"
    row = dict(kind="industry", name="A", code="881121", start=day, events=[
        dict(day=day, signal="B1", returns={})])
    with zipfile.ZipFile(tmp_path / "snapshot.zip", "w") as out:
        out.writestr("summary", json.dumps(dict(days=[day], results=[row], total=3, failed=[{"name": "X"}])))
    result = scan.report("industry")
    assert result["eligible"] == 1 and result["matches"][0]["name"] == "A"
    assert result["stats"][0]["win"] is None
    assert not scan.report("concept")["matches"]
    with pytest.raises(ValueError):
        scan.report("industry", "2027-01-01")


def test_twelve_month_window_month_end_and_leap_year():
    assert board.window_start(date(2027, 1, 31)) == date(2026, 1, 31)
    assert board.window_start(date(2024, 8, 31)) == date(2023, 8, 31)
    rows = [{"date": d} for d in ("2025-12-31", "2026-01-01", "2027-01-01", "2027-01-02")]
    assert board.trim(rows, date(2027, 1, 1)) == rows[1:3]


def test_tdx_industry_prefixes_and_capped_members():
    import struct

    def group(n):
        data = bytearray(386 + 2813)
        struct.pack_into("<H9sHH", data, 384, 1, b"TEST", n, 2)
        for i in range(n):
            struct.pack_into("7s", data, 399 + 7 * i, f"{i:06}".encode())
        return data

    cfg = ("A|881121|12|1|1|X200502\nA|881122|12|1|1|X20\nB|880491|2|1|1|T0302\n"
           "C|880555|4|1|1|TEST\nD|880556|5|1|1|TEST\nE|880201|3|1|1|1")
    hy = b"0|001313|T030204|||X200502\n0|002311|T030204|||X200503"
    boards = tdx.parse_directory(cfg.encode(), hy, group(400), group(1), b"")
    assert boards["881121"]["stocks"] == ["001313"]
    assert boards["881122"]["stocks"] == boards["880491"]["stocks"] == ["001313", "002311"]
    assert not boards["880555"]["complete"] and boards["880556"]["complete"]
    assert not boards["880201"]["stocks"]
    with pytest.raises(ValueError):
        tdx.blocks(group(2)[:-1])


def test_day_scaling_and_gaps():
    days = ["2026-12-29", "2026-12-30", "2026-12-31"]
    raw = tdx.BAR.pack(20261231, 80570, 81468, 80033, 80409, 818628992, 885128, 0)
    row = tdx.bars(raw, days)[0]
    assert row["close"] == 804.09 and row["volume"] == 885128
    with pytest.raises(ValueError):
        tdx.bars(raw[:-1], days)
    with pytest.raises(ValueError):
        tdx.bars(tdx.BAR.pack(20261229, 1, 1, 1, 1, 1, 1, 0) + raw, days)


def test_scan_rejects_stale_source_and_keeps_last_snapshot(monkeypatch, tmp_path):
    from src.services import sector_scan as scan
    days = ["2026-12-31"]
    monkeypatch.setattr(scan, "folder", lambda: tmp_path)
    monkeypatch.setattr(scan, "sessions", lambda: days)
    item = dict(code="881121", name="水产饲料", kind="industry", stocks=["001313"], complete=True)
    monkeypatch.setattr(tdx, "directory", lambda: {"881121": item})
    raw = tdx.BAR.pack(20261231, 80570, 81468, 80033, 80409, 818628992, 885128, 0)
    monkeypatch.setattr(tdx, "daily_files", lambda codes: nullcontext(lambda code: raw))
    scan.scan(days)
    assert scan.snapshot("industry")["items"][0]["name"] == "水产饲料"
    assert scan.snapshot("industry", "881121")["items"][0]["close"] == 804.09
    days.append("2027-01-04")
    with pytest.raises(ValueError):
        scan.scan(days)
    assert scan.snapshot("industry")["stale"]
    assert scan.read("members-industry-881121")["day"] == "2026-12-31"
