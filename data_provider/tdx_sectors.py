"""Tongdaxin sector directory, constituent files and official EOD archive."""
import io
import logging
import re
import struct
import tempfile
import zipfile
from collections import defaultdict
from contextlib import contextmanager
from datetime import date

import requests

logger = logging.getLogger(__name__)
URL = "https://data.tdx.com.cn/vipdoc/hsjday.zip"
KINDS = {"2": "industry", "12": "industry", "3": "region", "4": "concept", "5": "style"}
BAR = struct.Struct("<5IfII")


def _download(api, name):
    data = bytearray()
    while len(data) < 16_000_000:
        part = api.get_report_file(name, len(data))
        if not part or part["chunksize"] != len(part.get("chunkdata", b"")):
            raise ValueError("Malformed report file")
        if not part["chunksize"]:
            if not data:
                raise ValueError(f"Missing {name}")
            return data
        data.extend(part["chunkdata"])
    raise ValueError("Oversized report file")


def directory():
    from pytdx.config.hosts import hq_hosts
    from pytdx.hq import TdxHq_API
    from data_provider.pytdx_fetcher import _parse_hosts_from_env

    hosts = _parse_hosts_from_env() or [(ip, port) for label, ip, port in hq_hosts if "主站Z" in label]
    for ip, port in hosts:
        api = TdxHq_API(raise_exception=True)
        try:
            api.connect(ip, port, time_out=5)
            with zipfile.ZipFile(io.BytesIO(_download(api, "zhb.zip"))) as cfg:
                return parse_directory(cfg.read("tdxzs3.cfg"), _download(api, "tdxhy.cfg"),
                                       _download(api, "block_gn.dat"), _download(api, "block_fg.dat"),
                                       cfg.read("spblock.dat"))
        except Exception as exc:
            logger.warning("TDX directory node failed: %s", exc)
        finally:
            api.disconnect()
    raise RuntimeError("No TDX directory available")


def blocks(raw):
    from pytdx.reader.block_reader import BlockReader
    if len(raw) != 386 + 2813 * int.from_bytes(raw[384:386], "little"):
        raise ValueError("Incomplete block file")
    result = {}
    for row in BlockReader().get_data(bytearray(raw), 1):
        codes = row["code_list"].split(",") if row["stock_count"] else []
        if len(codes) > 400 or any(not re.fullmatch("[0-9]{6}", c) for c in codes):
            raise ValueError("Invalid constituent")
        result[row["blockname"]] = codes
    return result


def parse_directory(raw, hy, gn, fg, special):
    groups = {"4": blocks(gn), "5": blocks(fg)}
    large = {}
    for entry in special.decode("gbk").split("#"):
        lines = entry.splitlines()
        if lines:
            large[lines[0]] = [s[1:] for s in lines[1:] if re.fullmatch("[012][0-9]{6}", s)]
    industries = defaultdict(list)
    for line in hy.decode("gbk").splitlines():
        fields = line.split("|")
        if not re.fullmatch("[0-9]{6}", fields[1]):
            raise ValueError("Invalid industry file")
        for key in (fields[2], fields[5]):
            for end in range(3, len(key) + 1, 2):
                industries[key[:end]].append(fields[1])
    boards = {}
    for line in raw.decode("gbk").splitlines():
        name, code, group, _, _, key = line.split("|")[:6]
        if group not in KINDS:
            continue
        if not re.fullmatch("88[0-9]{4}", code) or code in boards:
            raise ValueError("Invalid TDX directory")
        codes = industries.get(key, []) if group in ("2", "12") else groups.get(group, {}).get(key, [])
        complete = bool(codes)
        if group in groups and len(codes) == 400:
            extended = large.get(key, [])
            complete = len(extended) > 400 and set(codes).issubset(extended)
            if complete:
                codes = extended
        boards[code] = dict(kind=KINDS[group], code=code, name=name, stocks=sorted(set(codes)), complete=complete)
    if {b["kind"] for b in boards.values()} != set(KINDS.values()):
        raise ValueError("Missing sector categories")
    return boards


def _range(session, start, stop, size, tag):
    headers = {"Range": f"bytes={start}-{stop - 1}", "If-Match": tag, "Accept-Encoding": "identity"}
    with session.get(URL, headers=headers, timeout=(8, 60), stream=True) as r:
        r.raise_for_status()
        if (r.status_code != 206 or r.headers.get("ETag") != tag
                or r.headers.get("Content-Range") != f"bytes {start}-{stop - 1}/{size}"):
            raise ValueError("Changed TDX archive or unsupported range")
        data = r.content
        if len(data) != stop - start:
            raise ValueError("Truncated TDX archive")
        return data


@contextmanager
def _daily_archive():
    """Read the directory once and pin all byte ranges to the same archive."""
    with requests.Session() as session, tempfile.TemporaryFile() as file:
        head = session.head(URL, timeout=10)
        head.raise_for_status()
        size, tag = int(head.headers["Content-Length"]), head.headers["ETag"]
        tail = max(0, size - 3_000_000)
        file.seek(tail)
        file.write(_range(session, tail, size, size, tag))
        with zipfile.ZipFile(file) as archive:
            def populate(start, stop):
                file.seek(start)
                file.write(_range(session, start, min(size, stop), size, tag))

            yield archive, populate


def etf_amounts(symbols, day):
    """Read selected ETF entries only. Never infer volume units from ETF prices."""
    target = int(day.replace("-", ""))
    with _daily_archive() as (archive, populate):
        for entry in archive.infolist():
            name = entry.filename.replace(chr(92), "/")
            symbol = name[-12:-4]
            if symbol not in symbols or name != f"{symbol[:2]}/lday/{symbol}.day":
                continue
            populate(entry.header_offset, entry.header_offset + entry.compress_size + 256)
            data = archive.read(entry)
            if len(data) % BAR.size:
                continue
            for offset in range(len(data) - BAR.size, -1, -BAR.size):
                dt, _, _, _, close, amount, _, _ = BAR.unpack_from(data, offset)
                if dt <= target:
                    if dt == target:
                        yield symbol, close / 1000, amount
                    break


@contextmanager
def daily_files(codes):
    """Download the contiguous sector segment in one request."""
    with _daily_archive() as (archive, populate):
        entries = {i.filename[-10:-4]: i for i in archive.infolist()
                   if re.fullmatch(r"sh/lday/sh88[0-9]{4}\.day", i.filename.replace(chr(92), "/"))
                   and i.filename[-10:-4] in codes}
        if not entries:
            raise ValueError("Missing TDX sector files")
        populate(min(i.header_offset for i in entries.values()),
                 max(i.header_offset + i.compress_size + 256 for i in entries.values()))
        yield lambda code: archive.read(entries[code])


def bars(raw, days):
    if len(raw) % BAR.size:
        raise ValueError("Truncated day file")
    start, end = (int(d.replace("-", "")) for d in (days[0], days[-1]))
    rows = []
    for day, o, h, low, c, amount, volume, _ in BAR.iter_unpack(raw):
        if start <= day <= end:
            if not low <= min(o, c) <= max(o, c) <= h:
                raise ValueError("Invalid OHLC")
            rows.append(dict(date=date(day // 10000, day // 100 % 100, day % 100).isoformat(), open=o / 100, high=h / 100,
                             low=low / 100, close=c / 100, volume=volume, amount=amount))
    if not rows or [r["date"] for r in rows] != days[-len(rows):]:
        raise ValueError("Incomplete trading sessions")
    return rows
