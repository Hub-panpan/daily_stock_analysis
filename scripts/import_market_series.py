#!/usr/bin/env python3
"""Import a downloaded zgnb active-market-value dashboard into configured local DB."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from src.services.index_board_service import import_amv  # noqa: E402


def import_latest(path):
    from src.services.market_series_ledger import candidate_path, preview_amv, scan_imports

    if path.resolve() != candidate_path(path.name):
        raise ValueError('文件不在配置的导入目录')
    files = scan_imports()['items']
    valid = [item for item in files if not item.get('error')]
    if not any(item['file'] == path.name for item in valid):
        raise ValueError('下载文件未通过看板校验')
    latest = max(valid, key=lambda item: (item['end'], item['created_at'], item['file']))
    if latest['file'] != path.name:
        return {'skipped': True, 'reason': '目录中已有更新的行情文件', 'file': latest['file']}
    report, *_, old_end = preview_amv(path)
    if report['already_imported'] or (old_end and report['end'] < str(old_end)):
        return {'skipped': True, 'reason': '已导入或行情日期较旧', 'file': path.name}
    if not report['changed_from']:
        return {'skipped': True, 'reason': '行情和区间均未变化', 'file': path.name}
    return import_amv(path, allow_revisions=True, expected_sha=latest['sha256'],
                      expected_revision=latest['db_revision'])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, help="下载的 amv dashboard JSON 文件")
    parser.add_argument('--preview', action='store_true', help='仅预览新增与修订')
    parser.add_argument('--allow-revisions', action='store_true', help='允许覆盖已预览的历史修订')
    parser.add_argument('--latest', action='store_true', help='仅自动导入目录内最新有效文件，允许同日修订')
    args = parser.parse_args()
    if args.preview:
        from src.services.market_series_ledger import preview_amv
        result = preview_amv(args.file)[0]
    elif args.latest:
        result = import_latest(args.file)
    else:
        result = import_amv(args.file, allow_revisions=args.allow_revisions)
    print(json.dumps(result, ensure_ascii=False, default=str))
