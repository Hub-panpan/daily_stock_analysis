export type RotationReportParts = {
  /** Model id reported after the "AI解读 ·" marker, empty when absent. */
  aiModel: string;
  /** Commentary body written by the AI; empty for legacy or fallback reports. */
  aiText: string;
  /** Quantitative broadcast text generated before the AI section. */
  quantitative: string;
  /** Trailing research disclaimer, empty when absent. */
  disclaimer: string;
};

const DISCLAIMER = '模拟研究，不构成投资建议。';
const AI_SECTION_PATTERN = /(?:^|\n)AI解读\s*·\s*([^\n]*)\n?/;

/**
 * Split a persisted rotation report into its AI commentary and the
 * quantitative broadcast text it was based on, so the page can present the
 * commentary first and fold the raw broadcast separately.
 */
export function parseRotationReport(report: string): RotationReportParts {
  const normalized = (report || '').replace(/\r\n/g, '\n').trim();
  let rest = normalized;
  let disclaimer = '';
  if (rest.endsWith(DISCLAIMER)) {
    disclaimer = DISCLAIMER;
    rest = rest.slice(0, -DISCLAIMER.length).trimEnd();
  }

  const match = AI_SECTION_PATTERN.exec(rest);
  if (!match) {
    return { aiModel: '', aiText: '', quantitative: rest, disclaimer };
  }

  const quantitative = rest.slice(0, match.index).trim();
  const aiText = rest.slice(match.index + match[0].length).trim();
  return {
    aiModel: match[1].trim(),
    aiText,
    quantitative,
    disclaimer,
  };
}
