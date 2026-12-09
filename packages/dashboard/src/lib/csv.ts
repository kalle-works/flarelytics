/**
 * Quote a value for a CSV cell. Cells that start with a formula trigger
 * (= + - @, or a tab/CR that spreadsheets strip before checking) are
 * prefixed with a single quote so Excel, Numbers and Sheets show them as
 * text instead of evaluating them. Page paths and referrers are attacker
 * controlled via /track, so the export must not become a formula vector.
 */
export function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export function tableToCsv(rows: Iterable<Iterable<unknown>>): string {
  const lines: string[] = [];
  for (const row of rows) lines.push(Array.from(row, csvCell).join(','));
  return lines.join('\n');
}

export interface CsvSection {
  title: string;
  header: string[];
  rows: unknown[][];
}

/**
 * One CSV file holding several tables: each section is a title row, the
 * header row and the data rows, with a blank line between sections.
 */
export function sectionsToCsv(sections: CsvSection[]): string {
  return sections
    .map((s) => tableToCsv([[s.title], s.header, ...s.rows]))
    .join('\n\n');
}

// What an export was built from. Written into the file (and its name) so a
// filtered or short-period export cannot be mistaken for the whole picture.
export interface ExportScope {
  site: string;
  period: string;
  filters: Record<string, string>;
}

export function exportContextRow(scope: ExportScope): string[] {
  const filters = Object.entries(scope.filters).map(([k, v]) => k + '=' + v);
  return ['Site', scope.site, 'Period', scope.period, 'Filters', filters.length ? filters.join('; ') : 'none'];
}

export function exportFileStem(scope: ExportScope): string {
  const filtered = Object.keys(scope.filters).length > 0;
  return 'flarelytics-' + scope.site.replace(/[^a-z0-9.-]/gi, '_') + '-' + scope.period + (filtered ? '-filtered' : '');
}
