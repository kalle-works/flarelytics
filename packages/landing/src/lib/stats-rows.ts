// HTML builders for the public /stats page. Page paths, referrers and device
// labels arrive from /public-stats, and every one of them can be set by anyone
// who POSTs to /track, so each value is escaped before it reaches innerHTML.

const ENTITY_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function esc(value: unknown): string {
  if (value == null) return '';
  return String(value).replace(/[&<>"']/g, (m) => ENTITY_MAP[m]);
}

export function fmt(n: number | null | undefined): string {
  return n == null ? '—' : n.toLocaleString('en');
}

type Row = Record<string, unknown>;

/** Table rows for a label/count list, capped at eight rows. */
export function tableRowsHtml(rows: Row[], labelKey: string, countKey: string): string {
  return rows
    .slice(0, 8)
    .map((r) => {
      const label = r[labelKey];
      const text = label ? esc(label) : '—';
      return `<tr><td title="${esc(label ?? '')}">${text}</td><td>${fmt(r[countKey] as number)}</td></tr>`;
    })
    .join('');
}

/** One device share bar. */
export function deviceRowHtml(device: string, pct: number): string {
  return `<div class="device-row"><span class="device-label">${esc(device)}</span><div class="device-track"><div class="device-bar" style="width:${pct}%"></div></div><span class="device-pct">${pct}%</span></div>`;
}
