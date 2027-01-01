import { useEffect, useState } from 'react';
import api from '../../api';
import { money, percent, priceChange, priceColor } from '../../utils/quoteFormat';
import { formatClosePrice } from '../../utils/formatClosePrice';

type Quote = {
  code: string;
  close?: number | null;
  change?: number | null;
  amount?: number | null;
  turnover_rate?: number | null;
  total_mv?: number | null;
  circ_mv?: number | null;
};

type BoardRef = { code: string; name: string; level?: number | null };
type StockBoards = { code: string; industry: BoardRef[]; concept: BoardRef[] };

const LEVEL_LABELS = ['一级', '二级', '三级'];

export default function StockQuoteSummary({ name, candidate, date }: {
  name: string; candidate: Quote; date: string;
}) {
  const [boards, setBoards] = useState<StockBoards>();
  useEffect(() => {
    const controller = new AbortController();
    setBoards(undefined);
    api
      .get<StockBoards>(`/api/v1/index-board/sectors/stock-boards?code=${candidate.code}`, { signal: controller.signal, timeout: 15000 })
      .then(({ data }) => { if (!controller.signal.aborted) setBoards(data); })
      .catch(() => {});
    return () => controller.abort();
  }, [candidate.code]);

  const chips = (list: BoardRef[], withLevel: boolean) => list.map((b) => (
    <span key={b.code} className="rounded bg-primary/10 px-1.5 py-px text-primary/80">
      {withLevel && b.level != null && <small className="mr-0.5 text-secondary-text">{LEVEL_LABELS[b.level]}</small>}
      {b.name}
    </span>
  ));

  return (
    <>
      <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
        <strong>{name}</strong>
        <span className="text-secondary-text">{candidate.code}</span>
        <span className="tabular-nums">{formatClosePrice(candidate.close)}</span>
        <span className="tabular-nums" style={{ color: priceColor(candidate.change) }}>{priceChange(candidate.change)}</span>
      </div>
      <div className="flex w-full flex-wrap gap-x-3 gap-y-0.5 text-xs" title={`${date} 的行情数据`}>
        <span><span className="text-secondary-text">成交额</span> <span className="tabular-nums">{money(candidate.amount)}</span></span>
        <span><span className="text-secondary-text">换手率</span> <span className="tabular-nums">{percent(candidate.turnover_rate)}</span></span>
        <span><span className="text-secondary-text">总市值</span> <span className="tabular-nums">{money(candidate.total_mv)}</span></span>
        <span><span className="text-secondary-text">流通市值</span> <span className="tabular-nums">{money(candidate.circ_mv)}</span></span>
      </div>
      {boards && (boards.industry.length > 0 || boards.concept.length > 0) && (
        <div className="flex w-full flex-wrap items-center gap-1 text-xs" title="本地通达信板块归属">
          <span className="text-secondary-text">板块</span>
          {chips(boards.industry, true)}
          {chips(boards.concept.slice(0, 6), false)}
          {boards.concept.length > 6 && <span className="text-secondary-text">+{boards.concept.length - 6}</span>}
        </div>
      )}
    </>
  );
}
