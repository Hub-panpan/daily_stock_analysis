import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ReportMarkdownBody } from '../ReportMarkdownBody';

describe('ReportMarkdownBody', () => {
  it('shrinks trend circles in table cells without dropping text', () => {
    const markdown = [
      '| 指数 | 涨跌幅 |',
      '| --- | --- |',
      '| 上证指数 | 🟢 +0.77% |',
      '| 深证成指 | 🔴 -0.52% |',
    ].join('\n');

    const { container } = render(<ReportMarkdownBody content={markdown} />);
    const markers = container.querySelectorAll('td .trend-marker');
    expect(Array.from(markers).map((node) => node.textContent)).toEqual(['🟢', '🔴']);
    const cells = Array.from(container.querySelectorAll('td'));
    expect(cells[1].textContent).toBe('🟢 +0.77%');
    expect(cells[3].textContent).toBe('🔴 -0.52%');
  });

  it('wraps inline trend circles in lists and leaves other emoji alone', () => {
    const markdown = '- **上证指数**: 3610.97 (⚪ 0.00%)\n- 备注 🔵 不动\n';

    const { container } = render(<ReportMarkdownBody content={markdown} />);
    const items = Array.from(container.querySelectorAll('li'));
    expect(items[0].querySelector('.trend-marker')?.textContent).toBe('⚪');
    expect(items[0].textContent).toBe('上证指数: 3610.97 (⚪ 0.00%)');
    expect(items[1].querySelector('.trend-marker')).toBeNull();
  });
});
