import { describe, expect, it } from 'vitest';
import { parseRotationReport } from '../rotationReport';

describe('parseRotationReport', () => {
  it('splits the AI commentary from the quantitative broadcast and disclaimer', () => {
    const report = [
      '【棋行主线 · 空仓观察】2026-12-31',
      '活跃市值 122,625.6 亿 · 今日 2.15% · 两日 0.83%',
      '',
      'AI解读 · codex_cli',
      '活跃市值仍处空头区间，轮动主线集中在创新药，持续性待验证。',
      '模拟研究，不构成投资建议。',
    ].join('\n');

    expect(parseRotationReport(report)).toEqual({
      aiModel: 'codex_cli',
      aiText: '活跃市值仍处空头区间，轮动主线集中在创新药，持续性待验证。',
      quantitative: '【棋行主线 · 空仓观察】2026-12-31\n活跃市值 122,625.6 亿 · 今日 2.15% · 两日 0.83%',
      disclaimer: '模拟研究，不构成投资建议。',
    });
  });

  it('keeps the whole text as quantitative when no AI section exists', () => {
    const report = '【棋行主线 · 持仓跟踪】2026-12-30\nAI解读暂不可用，已保留量化结果。';

    expect(parseRotationReport(report)).toEqual({
      aiModel: '',
      aiText: '',
      quantitative: report,
      disclaimer: '',
    });
  });

  it('handles CRLF input and missing disclaimer', () => {
    const report = '量化播报\r\nAI解读 · claude\r\n一句话总结。';

    expect(parseRotationReport(report)).toMatchObject({
      aiModel: 'claude',
      aiText: '一句话总结。',
      quantitative: '量化播报',
      disclaimer: '',
    });
  });
});
