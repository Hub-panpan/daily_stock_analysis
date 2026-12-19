import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import DailyReviewPage from '../DailyReviewPage';

vi.mock('../../api', () => ({ default: { get: async () => ({ data: {
  vibe_enabled: true, vibe_page_url: 'http://127.0.0.1:5930/daily-review',
} }) } }));
vi.mock('../../contexts/UiLanguageContext', () => ({ useUiLanguage: () => ({ language: 'zh' }) }));
vi.mock('../../components/daily-review/VibeReviewSections', () => ({ default: () => <div>市场全景</div> }));

afterEach(() => vi.unstubAllGlobals());

it.each(['192.168.1.104', 'localhost', 'example.org'])('shows the correct review for %s', async hostname => {
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => key === 'location' ? { hostname } : Reflect.get(target, key),
  }));
  render(<MemoryRouter><DailyReviewPage /></MemoryRouter>);
  if (hostname !== 'example.org') {
    expect(await screen.findByTitle('Vibe Research Daily Review')).toHaveAttribute('src', 'http://127.0.0.1:5930/');
  } else {
    expect(await screen.findByText('市场全景')).toBeInTheDocument();
    expect(screen.queryByTitle('Vibe Research Daily Review')).toBeNull();
  }
});
