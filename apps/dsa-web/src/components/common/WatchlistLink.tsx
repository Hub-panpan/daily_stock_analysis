import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';

type Props = {
  code: string;
  name?: string;
  children?: ReactNode;
};

export function WatchlistLink({ code, name, children }: Props) {
  const hasName = name && name !== code;
  return (
    <Link to={`/watchlist?code=${encodeURIComponent(code)}`}
      className="watchlist-link block cursor-pointer">
      <span className="flex w-fit max-w-full items-center gap-1 transition-colors duration-150">
        <span title={hasName ? name : undefined} className={hasName ? 'min-w-0 truncate' : 'font-mono'}>{name || code}</span>
        <ArrowUpRight aria-hidden="true" size={14} className="shrink-0 opacity-0 transition-opacity duration-150" />
      </span>
      {children}
    </Link>
  );
}
