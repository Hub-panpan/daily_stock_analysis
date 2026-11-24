const closePriceFormat = new Intl.NumberFormat('zh-CN', {
  useGrouping: false,
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

export function formatClosePrice(price: number | null | undefined, fallback = '—'): string {
  return price == null || !Number.isFinite(price) ? fallback : closePriceFormat.format(price);
}
