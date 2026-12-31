"""Feishu Card 2.0 delivery for the AMV rotation scheduled report."""
import json
from contextlib import closing
from datetime import datetime
from types import SimpleNamespace

from src.services import amv_rotation as rotation
from src.services.feishu_card_builder import build_feishu_cards_v2
from src.services.report_viewmodel import MarketReviewViewModel


def _result():
    rows = [
        dict(code="589720", name="科创创新药ETF国泰", rank=1, corr20=.90, corr60=.86,
             rs20=-.98, up20=None, down20=.77, j=34.35, move=None, streak=1,
             bias10=.22, bias20=-.59, bias60=-3.64, rules={}, flip=False,
             brick_direction=1, white=10.0, yellow=11.0),
        dict(code="563210", name="专精特新ETF富国", rank=2, corr20=.86, corr60=.91,
             rs20=-11.61, up20=None, down20=1.60, j=17.97, move=1, streak=1,
             bias10=-2.24, bias20=-5.65, bias60=-9.65, rules={}, flip=False,
             brick_direction=1, white=10.0, yellow=11.0),
    ]
    return dict(
        day="2026-12-31", signal="", departed=[],
        market=dict(close=122625.6, change_pct=2.15, two_day_pct=.83,
                    regime=dict(kind=0, days=20), trade_position=dict(holding=False)),
        account=dict(equity=100000.0, drawdown=0.0, wins=0, rounds=0,
                     selling=False, plan=[], positions={}, fills=[], cash=100000.0),
        environment=dict(bias10=-3.86, j=8.90, white=133615.98, yellow=143202.53),
        rows=rows,
    )


def _text(result):
    return (rotation.render(result, "棋行主线")
            + "\n\nAI解读 · codex_cli\n相关性前五集中度较高，注意下行波动。"
            + "\n模拟研究，不构成投资建议。")


def _config(tmp_path):
    return SimpleNamespace(amv_rotation_group="棋行主线", schedule_enabled=True,
                           schedule_analysis_scope="market",
                           database_path=str(tmp_path / "test.db"))


def test_rotation_viewmodel_builds_structured_feishu_card():
    result = _result()
    text = _text(result)
    vm = rotation._rotation_viewmodel(result, "棋行主线", text)

    assert isinstance(vm, MarketReviewViewModel)
    assert vm.title == "【棋行主线 · 空仓观察】"
    assert vm.report_date == "2026-12-31"
    assert vm.board_kind_label == "ETF 轮动"
    assert len(vm.overview_rows) == 6 and len(vm.amv_rows) == 4
    assert [idx.code for idx in vm.indices] == ["589720", "563210"]
    assert vm.indices[0].change_pct == "0.90/0.86"
    assert vm.summary_markdown == vm.markdown_fallback == text

    cards = build_feishu_cards_v2(vm, ensure_ascii_budget=False)
    assert len(cards) == 1
    assert cards[0]["schema"] == "2.0"
    assert cards[0]["header"]["template"] == "blue"
    blob = json.dumps(cards, ensure_ascii=False)
    for expected in ("活跃市值", "122,625.6 亿", "空头第20天", "模拟账户", "100,000.00",
                     "当日相关性前五", "589720", "0.90/0.86", "AI解读", "codex_cli",
                     "模拟研究，不构成投资建议", "ETF 轮动"):
        assert expected in blob


def test_panel_keeps_original_numbering_as_plain_text():
    """Leading "N. " markers in the archive panel must not become ordered lists."""
    result = _result()
    vm = rotation._rotation_viewmodel(result, "棋行主线", _text(result))
    cards = build_feishu_cards_v2(vm, ensure_ascii_budget=False)
    md = "\n".join(
        inner["content"]
        for card in cards for el in card["body"]["elements"]
        if el.get("tag") == "collapsible_panel"
        for inner in el["elements"] if inner.get("tag") == "markdown"
    )
    assert "1\\. 589720 科创创新药ETF国泰" in md
    assert "2\\. 563210 专精特新ETF富国" in md
    assert not md.startswith("1. 589720")
    assert "\n1. 589720" not in md


def test_rotation_viewmodel_marks_up_and_down_tones():
    result = _result()
    result["market"]["change_pct"] = -1.2
    result["account"]["equity"] = 98000.0
    vm = rotation._rotation_viewmodel(result, "棋行主线", _text(result))
    tones = {m.label: m.tone for m in (*vm.overview_rows, *vm.amv_rows)}
    assert tones["今日"] == "down"
    assert tones["两日"] == "up"
    assert tones["收益"] == "down"
    assert tones["活跃市值"] == "neutral"


def test_deliver_sends_viewmodel_and_marks_sent(tmp_path, monkeypatch):
    import src.notification as notification

    calls = []

    class FakeNotifier:
        def send_to_feishu(self, content, **kwargs):
            calls.append((content, kwargs))
            return True

    monkeypatch.setattr(notification, "NotificationService", FakeNotifier)
    config = _config(tmp_path)
    result = _result()
    text = _text(result)
    with closing(rotation.journal(config)) as db:
        db.execute("INSERT OR IGNORE INTO rotation VALUES (?,?,?,'sending',?,?)",
                   (config.amv_rotation_group, result["day"], 0, None, text))

    rotation.deliver(config, result["day"], text, result)

    assert len(calls) == 1
    assert isinstance(calls[0][1]["viewmodel"], MarketReviewViewModel)
    with closing(rotation.journal(config)) as db:
        assert db.execute("SELECT state FROM rotation").fetchone()[0] == "sent"


def test_deliver_falls_back_to_plain_text_when_viewmodel_fails(tmp_path, monkeypatch):
    import src.notification as notification

    calls = []

    class FakeNotifier:
        def send_to_feishu(self, content, **kwargs):
            calls.append((content, kwargs))
            return True

    monkeypatch.setattr(notification, "NotificationService", FakeNotifier)
    monkeypatch.setattr(rotation, "_rotation_viewmodel", lambda *a: (_ for _ in ()).throw(ValueError("bad snapshot")))
    config = _config(tmp_path)
    with closing(rotation.journal(config)) as db:
        db.execute("INSERT OR IGNORE INTO rotation VALUES (?,?,?,'sending',NULL,'x')",
                   (config.amv_rotation_group, "2026-12-31", 0))

    rotation.deliver(config, "2026-12-31", "x", {"broken": True})

    assert calls == [("x", {})]


def test_deliver_failure_keeps_delivery_failed(tmp_path, monkeypatch):
    import src.notification as notification

    class FakeNotifier:
        def send_to_feishu(self, content, **kwargs):
            return False

    monkeypatch.setattr(notification, "NotificationService", FakeNotifier)
    config = _config(tmp_path)
    with closing(rotation.journal(config)) as db:
        db.execute("INSERT OR IGNORE INTO rotation VALUES (?,?,?,'sending',NULL,'x')",
                   (config.amv_rotation_group, "2026-12-31", 0))

    rotation.deliver(config, "2026-12-31", "x")

    with closing(rotation.journal(config)) as db:
        assert db.execute("SELECT state FROM rotation").fetchone()[0] == "delivery_failed"


def test_tick_passes_snapshot_to_deliver(tmp_path, monkeypatch):
    config = _config(tmp_path)
    result = _result()
    payload = json.dumps(result, ensure_ascii=False, allow_nan=False)
    with closing(rotation.journal(config)) as db:
        db.execute("INSERT OR IGNORE INTO rotation VALUES (?,?,?,'ready',?,NULL)",
                   (config.amv_rotation_group, result["day"], 0, payload))

    calls = []
    monkeypatch.setattr(rotation, "interpret", lambda *a: "")
    monkeypatch.setattr(rotation, "deliver", lambda *a: calls.append(a))

    rotation.tick(config, now=datetime.now(rotation.CN))

    assert len(calls) == 1
    assert calls[0][0] is config and calls[0][1] == result["day"]
    assert "AI解读暂不可用" not in calls[0][2]
    assert calls[0][3]["day"] == result["day"]
    assert calls[0][3]["rows"] == result["rows"]
