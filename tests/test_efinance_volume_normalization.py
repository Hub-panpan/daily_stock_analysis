# -*- coding: utf-8 -*-
"""Offline tests for efinance lot-to-share volume normalization."""

import unittest

import pandas as pd

from data_provider.efinance_fetcher import EfinanceFetcher


class TestEfinanceVolumeNormalization(unittest.TestCase):
    def setUp(self) -> None:
        self.fetcher = EfinanceFetcher()

    def test_normalize_data_converts_lots_to_shares(self) -> None:
        raw = pd.DataFrame([{
            "股票代码": "600803",
            "股票名称": "新奥股份",
            "日期": "2026-11-27",
            "开盘": 22.20, "收盘": 21.74, "最高": 22.28, "最低": 21.52,
            "成交量": 125981, "成交额": 274548953.0, "涨跌幅": -0.5,
        }])

        result = self.fetcher._normalize_data(raw, "600803")

        self.assertEqual(result.iloc[0]["volume"], 12598100)
        self.assertEqual(result.iloc[0]["close"], 21.74)

    def test_normalize_data_handles_missing_and_invalid_volume(self) -> None:
        raw = pd.DataFrame([{
            "股票代码": "600803", "日期": "2026-11-27",
            "开盘": 22.20, "收盘": 21.74, "最高": 22.28, "最低": 21.52,
            "成交额": 274548953.0, "涨跌幅": -0.5,
        }])

        result = self.fetcher._normalize_data(raw, "600803")
        self.assertEqual(result.iloc[0]["volume"], 0)

    def test_normalize_data_is_idempotent_for_call(self) -> None:
        """Each call receives raw provider data; conversion must not compound within one call."""
        raw = pd.DataFrame([{
            "股票代码": "600803", "日期": "2026-11-27",
            "开盘": 22.20, "收盘": 21.74, "最高": 22.28, "最低": 21.52,
            "成交量": 1000, "成交额": 21740000.0, "涨跌幅": 0.0,
        }])

        first = self.fetcher._normalize_data(raw, "600803")
        second = self.fetcher._normalize_data(raw, "600803")
        self.assertEqual(first.iloc[0]["volume"], 100000)
        self.assertEqual(second.iloc[0]["volume"], 100000)


if __name__ == "__main__":
    unittest.main()
