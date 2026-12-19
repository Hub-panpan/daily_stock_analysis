import { useEffect, useState } from 'react';
import { portfolioApi } from '../api/portfolio';
import type { PortfolioCashLedgerListItem, PortfolioCashDirection } from '../types/portfolio';
import { formatCashDirectionLabel } from '../utils/portfolioFormat';
import { getParsedApiError } from '../api/error';

type Props = {
  accountId?: number;
  revision: number;
  pageSize: number;
  onDelete: (item: PortfolioCashLedgerListItem) => void;
};

export function CashLedgerDetails({accountId, revision, pageSize, onDelete}: Props) {
  const [page, setPage] = useState(1);
  const [direction, setDirection] = useState<PortfolioCashDirection | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const key = JSON.stringify([accountId, page, pageSize, direction, from, to, revision]);
  const [response, setResponse] = useState<{
    key: string; data?: {items: PortfolioCashLedgerListItem[]; total: number}; error?: string;
  }>();
  const result = response?.key === key ? response.data : undefined;
  const error = response?.key === key ? response.error : undefined;
  useEffect(() => {
    let active = true;
    portfolioApi.listCashLedger({accountId, page, pageSize, direction: direction || undefined,
      dateFrom: from || undefined, dateTo: to || undefined}).then(data => {
      if (!active) return;
      const last = Math.max(1, Math.ceil(data.total / pageSize));
      if (page > last) setPage(last);
      else setResponse({key, data});
    }).catch(err => { if (active) setResponse({key, error: getParsedApiError(err).message || '资金流水加载失败'}); });
    return () => { active = false; };
  }, [key, accountId, revision, pageSize, direction, from, to, page]);

  const pages = Math.ceil((result?.total ?? 0) / pageSize);
  return <>
    <div className="ledger-filters">
      <input type="date" aria-label="资金起始日期" value={from} onChange={e => {setFrom(e.target.value);setPage(1);}} />
      <input type="date" aria-label="资金结束日期" value={to} onChange={e => {setTo(e.target.value);setPage(1);}} />
      <select aria-label="资金方向" value={direction} onChange={e => {setDirection(e.target.value as PortfolioCashDirection | '');setPage(1);}}>
        <option value="">全部资金方向</option><option value="in">流入</option><option value="out">流出</option>
      </select>
    </div>
    {error ? <p role="alert">{error}</p> : !result ? <p>正在读取资金流水…</p> : !result.items.length ?
      <p className="py-3 text-secondary">暂无资金流水</p> :
      <div className="ledger-scroll"><table>
        <thead><tr><th>日期</th><th>方向</th><th>金额</th><th>币种</th><th>备注</th><th>{accountId ? '操作' : '账户'}</th></tr></thead>
        <tbody>{result.items.map(item => <tr key={item.id}>
          <td>{item.eventDate}</td><td className={item.direction === 'in' ? 'text-red-500' : 'text-emerald-500'}>{formatCashDirectionLabel(item.direction)}</td>
          <td>{item.amount.toLocaleString('zh-CN', {maximumFractionDigits: 4})}</td><td>{item.currency}</td><td>{item.note || '—'}</td>
          <td>{accountId ? <button onClick={() => onDelete(item)}>删除</button> : '#'+item.accountId}</td>
        </tr>)}</tbody>
      </table></div>}
    {pages > 1 && <div className="flex justify-end gap-3 py-2"><span>第 {page} / {pages} 页</span>
      <button disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
      <button disabled={page === pages} onClick={() => setPage(page + 1)}>下一页</button>
    </div>}
  </>;
}
