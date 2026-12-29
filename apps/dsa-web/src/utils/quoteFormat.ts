export const priceChange = (value?: number | null) => value == null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
export const priceColor = (value?: number | null) => value == null || value === 0
  ? 'var(--text-secondary-text)' : value > 0 ? 'var(--home-price-up)' : 'var(--home-price-down)';
export const money = (value?: number | null) => value == null ? '—' : `${(value / 1e8).toFixed(2)} 亿`;
export const percent = (value?: number | null) => value == null ? '—' : `${value.toFixed(2)}%`;
