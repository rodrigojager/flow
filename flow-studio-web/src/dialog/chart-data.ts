/**
 * Reads the chart viewer's data into categories and series. Accepted shapes:
 * - points of the Chart block (`{ group, value, series? }`), as `aggregateChartRows` makes them;
 * - plain rows: the first text field is the category, the first number field the value (rows are counted when no
 *   field is a number);
 * - a list of numbers;
 * - an object `{ kind?, rows | points | data }` wrapping one of the above, where `kind` is bar, line, area or pie.
 */
export type ChartKind = 'bar' | 'line' | 'area' | 'pie';

export interface ChartSeriesData {
    kind: ChartKind;
    title?: string;
    categories: string[];
    series: Array<{ name: string; values: number[] }>;
}

const KINDS: ChartKind[] = ['bar', 'line', 'area', 'pie'];
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function chartSeries(data: unknown): ChartSeriesData | undefined {
    let kind: ChartKind = 'bar';
    let title: string | undefined;
    let rows: unknown = data;
    if (isRecord(data)) {
        if (KINDS.includes(data.kind as ChartKind)) kind = data.kind as ChartKind;
        if (typeof data.title === 'string') title = data.title;
        rows = data.points ?? data.rows ?? data.data;
    }
    if (!Array.isArray(rows) || !rows.length) return undefined;
    if (rows.every(item => typeof item === 'number')) {
        return { kind, title, categories: rows.map((_, index) => String(index + 1)), series: [{ name: '', values: rows as number[] }] };
    }
    const records = rows.filter(isRecord);
    if (!records.length) return undefined;
    if (records.every(row => 'group' in row && typeof row.value === 'number')) {
        const categories = [...new Set(records.map(row => String(row.group)))];
        const names = [...new Set(records.map(row => (row.series === undefined ? '' : String(row.series))))];
        const series = names.map(name => ({
            name,
            values: categories.map(category => records
                .filter(row => String(row.group) === category && (row.series === undefined ? '' : String(row.series)) === name)
                .reduce((sum, row) => sum + (row.value as number), 0))
        }));
        return { kind, title, categories, series };
    }
    const sample = records[0];
    const categoryKey = Object.keys(sample).find(key => typeof sample[key] === 'string');
    const valueKey = Object.keys(sample).find(key => typeof sample[key] === 'number');
    if (!categoryKey) return undefined;
    const totals = new Map<string, number>();
    for (const row of records) {
        const category = String(row[categoryKey] ?? '');
        const value = valueKey && typeof row[valueKey] === 'number' ? (row[valueKey] as number) : 1;
        totals.set(category, (totals.get(category) ?? 0) + value);
    }
    return { kind, title, categories: [...totals.keys()], series: [{ name: valueKey ?? '', values: [...totals.values()] }] };
}
