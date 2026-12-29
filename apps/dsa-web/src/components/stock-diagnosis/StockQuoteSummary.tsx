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

export default function StockQuoteSummary({ name, candidate, date }: {
  name: string; candidate: Quote; date: string;
}) {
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
    </>
  );
}
