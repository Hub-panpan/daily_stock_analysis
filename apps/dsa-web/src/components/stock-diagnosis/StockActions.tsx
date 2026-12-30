import { useState } from 'react';
import { ChartNoAxesCombined, LoaderCircle, Star } from 'lucide-react';
import { analysisApi, DuplicateTaskError } from '../../api/analysis';
import { useStockPoolStore } from '../../stores/stockPoolStore';

type Props = {
  code: string;
  stockName?: string;
  saved: boolean;
  busy: boolean;
  onToggle: () => void;
};

const actionButton = 'inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border hover:bg-hover disabled:opacity-50';

export default function StockActions({ code, stockName, saved, busy, onToggle }: Props) {
  const label = saved ? '移出自选' : '加入自选';
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisNotice, setAnalysisNotice] = useState<{ code: string; text: string; failed: boolean }>();

  async function analyzeCandidate() {
    if (analyzing) return;
    setAnalyzing(true);
    setAnalysisNotice(undefined);
    try {
      const result = await analysisApi.analyzeAsync({
        homeSingle: true,
        stockCode: code,
        stockName,
        originalQuery: code,
        selectionSource: 'import',
        reportType: 'detailed',
        notify: useStockPoolStore.getState().notify,
      });
      if ('accepted' in result && !result.accepted.length) {
        const duplicate = result.duplicates.length > 0;
        setAnalysisNotice({ code, text: duplicate ? '分析任务已在队列中' : '分析提交失败，请重试', failed: !duplicate });
      } else {
        setAnalysisNotice({ code, text: '已提交分析，可在首页查看结果', failed: false });
      }
    } catch (error) {
      const duplicate = error instanceof DuplicateTaskError;
      setAnalysisNotice({ code, text: duplicate ? '分析任务已在队列中' : '分析提交失败，请重试', failed: !duplicate });
    } finally {
      setAnalyzing(false);
    }
  }

  return <>
    <button type="button" className={`${actionButton} ml-auto ${saved ? 'text-amber-400' : 'text-secondary-text'}`}
      disabled={busy} aria-pressed={saved} aria-label={label} title={label} onClick={onToggle}>
      <Star size={16} fill={saved ? 'currentColor' : 'none'} />
    </button>
    <button type="button" className={`${actionButton} text-cyan`} aria-label="自动分析" title="自动分析"
      disabled={analyzing} onClick={() => void analyzeCandidate()}>
      {analyzing ? <LoaderCircle size={16} className="animate-spin" /> : <ChartNoAxesCombined size={16} />}
    </button>
    {analysisNotice?.code === code && (
      <p role={analysisNotice.failed ? 'alert' : 'status'}
        className={`basis-full whitespace-normal text-xs ${analysisNotice.failed ? 'text-danger' : 'text-cyan'}`}>
        {analysisNotice.text}
      </p>
    )}
  </>;
}
