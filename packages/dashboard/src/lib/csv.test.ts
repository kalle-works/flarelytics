import { describe, it, expect } from 'vitest';
import { csvCell, tableToCsv, sectionsToCsv, exportContextRow, exportFileStem } from './csv';

describe('csvCell', () => {
  it('neutralises formula triggers at the start of a cell', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe('"\'=HYPERLINK(""http://evil"")"');
    expect(csvCell('+1')).toBe('"\'+1"');
    expect(csvCell('-x')).toBe('"\'-x"');
    expect(csvCell('@cmd')).toBe('"\'@cmd"');
  });

  it('leaves ordinary paths and numbers untouched apart from quoting', () => {
    expect(csvCell('/pricing')).toBe('"/pricing"');
    expect(csvCell(1234)).toBe('"1234"');
    expect(csvCell(null)).toBe('""');
  });

  it('joins rows with commas and newlines', () => {
    expect(tableToCsv([['a', 'b'], ['c', '=d']])).toBe('"a","b"\n"c","\'=d"');
  });
});

describe('sectionsToCsv', () => {
  it('puts each table in its own titled section of one file', () => {
    const csv = sectionsToCsv([
      { title: 'Top Pages', header: ['Path', 'Views'], rows: [['/a', 3]] },
      { title: 'Referrers', header: ['Source', 'Visits'], rows: [['x.com', 1]] },
    ]);
    expect(csv).toBe('"Top Pages"\n"Path","Views"\n"/a","3"\n\n"Referrers"\n"Source","Visits"\n"x.com","1"');
  });
});

describe('export scope', () => {
  it('says in the file and in the name when the export is filtered', () => {
    const scope = { site: 'a.com', period: '30d', filters: { country: 'FI', device: 'mobile' } };
    expect(exportContextRow(scope)).toEqual(['Site', 'a.com', 'Period', '30d', 'Filters', 'country=FI; device=mobile']);
    expect(exportFileStem(scope)).toBe('flarelytics-a.com-30d-filtered');
  });

  it('marks an unfiltered export as such', () => {
    const scope = { site: 'a.com', period: '7d', filters: {} };
    expect(exportContextRow(scope).slice(-2)).toEqual(['Filters', 'none']);
    expect(exportFileStem(scope)).toBe('flarelytics-a.com-7d');
  });
});
