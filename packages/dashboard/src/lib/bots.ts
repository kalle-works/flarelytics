// Bot traffic grouping for the "Categories" panel. The worker's `bot-hits`
// query only returns the 15 busiest user agents, while `bot-hits-total`
// counts every recorded bot hit. Dividing the grouped hits by the full total
// leaves the shares adding up to less than 100%, so the part of the total the
// grouped rows do not cover is reported as its own bucket instead.
import type { Row } from './rows';

export const OTHER_BOTS_LABEL = 'Other';
export const UNLISTED_BOTS_LABEL = 'Not in top user agents';

const BOT_CATEGORIES: { label: string; patterns: string[] }[] = [
  { label: 'Search engines', patterns: ['googlebot', 'bingbot', 'yandex', 'baidu', 'slurp'] },
  { label: 'AI crawlers', patterns: ['gptbot', 'claudebot', 'bytespider'] },
  { label: 'SEO tools', patterns: ['ahrefs', 'semrush', 'moz.com', 'dotbot'] },
  { label: 'Social', patterns: ['facebookexternalhit', 'twitterbot', 'linkedinbot', 'whatsapp', 'telegrambot'] },
  { label: 'Monitoring', patterns: ['lighthouse', 'pagespeed', 'gtmetrix', 'pingdom', 'uptimerobot'] },
];

export function categorizeBot(userAgent: unknown): string {
  const lower = String(userAgent ?? '').toLowerCase();
  for (const category of BOT_CATEGORIES) {
    if (category.patterns.some((p) => lower.includes(p))) return category.label;
  }
  return OTHER_BOTS_LABEL;
}

export interface BotCategoryShare {
  label: string;
  hits: number;
  // Share of `totalBotHits`, 0-100.
  pct: number;
}

// Groups the listed user agents by category and adds an extra bucket for the
// hits that fall outside the listed rows, so the shares always add up to
// 100% of `totalBotHits` (or of the listed hits, if the total is smaller).
export function summarizeBotCategories(userAgents: Row[], totalBotHits: number): BotCategoryShare[] {
  const hitsByLabel = new Map<string, number>();
  let listed = 0;
  for (const row of userAgents) {
    const hits = parseFloat(String(row.hits)) || 0;
    listed += hits;
    const label = categorizeBot(row.user_agent);
    hitsByLabel.set(label, (hitsByLabel.get(label) || 0) + hits);
  }
  const total = Math.max(totalBotHits, listed);
  if (total <= 0) return [];
  if (total > listed) hitsByLabel.set(UNLISTED_BOTS_LABEL, total - listed);
  return [...hitsByLabel.entries()]
    .map(([label, hits]) => ({ label, hits, pct: (hits / total) * 100 }))
    .sort((a, b) => b.hits - a.hits);
}
