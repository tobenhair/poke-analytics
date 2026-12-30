// The News tab: headlines from the public `news` table (written server-side by
// the news-fetch job), grouped by category. Feed text is untrusted: escaped,
// and only http(s) links.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { escHtml, safeUrl } from '../core/format.js';
import { state } from '../core/state.js';

// ── News: TCG-first headlines from the public `news` table ──
// Browsers can't fetch third-party RSS (no CORS), so a scheduled server job
// (supabase/functions/news-fetch) writes rows here; the client only reads. The
// table is public-read, so this runs for both signed-in and logged-out (demo)
// visitors. Fire-and-forget — a news failure never blocks the app or the demo.
// Only headline + source + link is shown; never article bodies.
const NEWS_CATS = [
  { key: 'tcg',       label: 'Pokémon TCG' },   // priority — always first
  { key: 'investing', label: 'Investing' },
  { key: 'business',  label: 'Business' },
];

export async function loadNews() {
  if (!state.sbClient) return;
  try {
    const { data, error } = await state.sbClient.from('news')
      .select('source,category,title,url,published_at')
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(120);
    if (error) throw error;
    state.newsItems = data || [];
  } catch { state.newsItems = []; }   // stay silent; the panel simply won't show
  renderNews();
}

function newsAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (isNaN(s) || s < 0) return '';
  if (s < 3600)  return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const newsCatLabel = k => (NEWS_CATS.find(c => c.key === k) || {}).label || k;

function newsRowHtml(n) {
  const ago = n.published_at ? ` · ${newsAgo(n.published_at)}` : '';
  return `<li><a class="news-link" href="${escHtml(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">
    <div class="news-title">${escHtml(n.title)}</div>
    <div class="news-meta"><span class="news-cat">${escHtml(newsCatLabel(n.category))}</span> · ${escHtml(n.source)}${ago}</div>
  </a></li>`;
}

function renderNews() {
  const has = state.newsItems.length > 0;
  // The grouped full list, by category (TCG first, newest within), rendered into
  // the News tab pane (the only .news-full now — the demo teaser/overlay were
  // removed; the demo teases News as an account feature instead).
  const grouped = has ? NEWS_CATS.map(c => {
    const items = state.newsItems.filter(n => n.category === c.key).slice(0, 25);
    return items.length
      ? `<div class="news-group"><div class="news-group-title">${c.label}</div><ul>${items.map(newsRowHtml).join('')}</ul></div>`
      : '';
  }).join('') : `<div class="news-empty">No news yet.</div>`;
  document.querySelectorAll('.news-full').forEach(el => { el.innerHTML = grouped; });
  // Reveal the News tab only once there are rows (static/xlsx builds have none,
  // so no dead tab). The arrow-key nav already skips a `hidden` tab.
  const newsTab = document.getElementById('tabbtn-news');
  if (newsTab) newsTab.hidden = !has;
}
