#!/usr/bin/env python3
"""Import a downloaded zgnb active-market-value dashboard into configured local DB."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from src.services.index_board_service import import_amv  # noqa: E402

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="下载的 amv dashboard JSON 文件")
    parser.add_argument('--preview', action='store_true', help='仅预览新增与修订')
    parser.add_argument('--allow-revisions', action='store_true', help='允许覆盖已预览的历史修订')
    args = parser.parse_args()
    if args.preview:
        from src.services.market_series_ledger import preview_amv
        result = preview_amv(args.file)[0]
    else:
        result = import_amv(args.file, allow_revisions=args.allow_revisions)
    print(json.dumps(result, ensure_ascii=False, default=str))
