#!/usr/bin/env python3
"""Update the four standard indices to the latest completed session, without LLM calls."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from src.services.index_board_updates import ensure_indices_current  # noqa: E402

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--force', action='store_true', help='忽略已完成检查和失败重试间隔')
    args = parser.parse_args()
    result = ensure_indices_current(force=args.force)
    print(json.dumps(result, ensure_ascii=False))
    sys.exit(0 if all(item['status'] in ('current', 'updated') for item in result.values()) else 1)
