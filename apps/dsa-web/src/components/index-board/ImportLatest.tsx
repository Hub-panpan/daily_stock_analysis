import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { indexBoardApi } from '../../api/indexBoard';

type Props = {
  current?: string | null;
  disabled?: boolean;
  onImported: () => void;
};

export default function ImportLatest({ current, disabled, onImported }: Props) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  async function check() {
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      const files = await indexBoardApi.scanImports();
      const latest = files.filter(file => !file.error && file.end)
        .sort((a, b) => b.end.localeCompare(a.end)
          || (b.created_at ?? 0) - (a.created_at ?? 0)
          || b.file.localeCompare(a.file))[0];
      if (!latest) {
        setFailed(true);
        setMessage(files.length ? '没有有效的行情 JSON' : '导入目录中没有 JSON');
        return;
      }
      const unchanged = !latest.new && !latest.revised && !latest.regime_changed;
      if (latest.already_imported || unchanged || (current && latest.end < current)) {
        setMessage(`已是最新 · ${current || latest.end}`);
        if (current && latest.end > current) onImported();
        return;
      }
      const result = await indexBoardApi.applyImport(latest, latest.revised > 0);
      setMessage(result.skipped ? '已导入，正在刷新' :
        `已更新至 ${latest.end} · 新增 ${result.new} 条，修订 ${result.revised} 条`);
      onImported();
    } catch {
      setFailed(true);
      setMessage('检查导入失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" disabled={disabled || busy} onClick={check}
      className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 font-medium text-foreground hover:bg-muted disabled:opacity-60">
      <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
      {busy ? '检查中…' : '检查导入'}
    </button>
    {message && <span role={failed ? 'alert' : 'status'} className={failed ? 'text-danger' : 'text-secondary-text'}>{message}</span>}
  </>;
}
