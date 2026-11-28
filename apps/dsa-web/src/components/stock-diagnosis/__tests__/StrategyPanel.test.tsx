import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import StrategyPanel, { type DiagnosisRule } from '../StrategyPanel';

const factor = (status: DiagnosisRule['factors'][number]['status']) => ({
  name: '条件', actual: 1, operator: '>=', threshold: 1, status, reason: null,
});

describe('StrategyPanel', () => {
  it('renders as an embedded panel and prioritizes matched strategies', () => {
    const rules: DiagnosisRule[] = [
      { name: '未匹配战法', period: 'daily', status: 'unmatched', factors: [factor('failed')] },
      { name: '底部暴力K', period: 'daily', status: 'matched', factors: [factor('passed')] },
    ];

    render(<StrategyPanel rules={rules} date="2026-11-25" error="" embedded />);

    const summaries = screen.getAllByText(/(?:未匹配战法|底部暴力K)/);
    expect(summaries[0]).toHaveTextContent('底部暴力K');
    expect(screen.getByText('数据截至 2026-11-25 · 本地规则校验')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '战法诊断' })).not.toHaveClass('border');
  });
});
