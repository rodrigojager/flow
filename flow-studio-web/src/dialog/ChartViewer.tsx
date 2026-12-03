import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { chartSeries } from './chart-data';

type ECharts = { setOption(option: unknown): void; resize(): void; dispose(): void };

let loader: Promise<(element: HTMLElement) => ECharts> | undefined;

/** ECharts is loaded on first use, with only the bar, line and pie charts and the SVG renderer. */
function loadECharts(): Promise<(element: HTMLElement) => ECharts> {
    loader ??= Promise.all([import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers')]).then(
        ([core, charts, components, renderers]) => {
            core.use([charts.BarChart, charts.LineChart, charts.PieChart, components.GridComponent, components.TooltipComponent, components.LegendComponent, renderers.SVGRenderer]);
            return (element: HTMLElement) => core.init(element, undefined, { renderer: 'svg' }) as unknown as ECharts;
        }
    );
    return loader;
}

function cssColor(name: string, fallback: string): string {
    const value = typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
}

/** The chart viewer: the Chart block's points or plain rows, drawn with the Studio's chart component (ECharts). */
export function ChartViewer({ data, title }: { data: unknown; title?: string }) {
    const host = useRef<HTMLDivElement>(null);
    const [failed, setFailed] = useState(false);
    const chart = chartSeries(data);

    useEffect(() => {
        if (!chart || !host.current) return undefined;
        let instance: ECharts | undefined;
        let alive = true;
        const element = host.current;
        const text = cssColor('--tx2', '#a4acb9');
        const line = cssColor('--line2', '#262c37');
        const palette = ['--blue', '--green', '--amber', '--violet', '--rose'].map(name => cssColor(name, '#6ea8ff'));
        loadECharts()
            .then(init => {
                if (!alive) return;
                instance = init(element);
                const pie = chart.kind === 'pie';
                instance.setOption({
                    animation: !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
                    color: palette,
                    textStyle: { color: text },
                    tooltip: { trigger: pie ? 'item' : 'axis' },
                    legend: chart.series.length > 1 || pie ? { textStyle: { color: text } } : undefined,
                    grid: pie ? undefined : { left: 40, right: 16, top: 24, bottom: 32 },
                    xAxis: pie ? undefined : { type: 'category', data: chart.categories, axisLine: { lineStyle: { color: line } } },
                    yAxis: pie ? undefined : { type: 'value', splitLine: { lineStyle: { color: line } } },
                    series: pie
                        ? [{ type: 'pie', radius: ['35%', '65%'], data: chart.categories.map((name, index) => ({ name, value: chart.series[0].values[index] })) }]
                        : chart.series.map(series => ({ name: series.name, type: chart.kind === 'area' ? 'line' : chart.kind, areaStyle: chart.kind === 'area' ? {} : undefined, data: series.values }))
                });
            })
            .catch(() => alive && setFailed(true));
        const resize = () => instance?.resize();
        window.addEventListener('resize', resize);
        return () => {
            alive = false;
            window.removeEventListener('resize', resize);
            instance?.dispose();
        };
    }, [chart && JSON.stringify(chart)]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!chart) return <p className="fs-viewer__empty">{t('dialog.viewer.noChartData')}</p>;
    if (failed) return <p className="fs-viewer__empty">{t('dialog.viewer.chartFailed')}</p>;
    const summary = chart.categories.map((category, index) => `${category}: ${chart.series.map(series => series.values[index]).join(', ')}`).join('; ');
    return <div ref={host} className="fs-viewer__chart" role="img" aria-label={t('dialog.viewer.chartAria', { title: title ?? chart.title ?? '', summary })} data-testid="viewer-chart-canvas" />;
}
