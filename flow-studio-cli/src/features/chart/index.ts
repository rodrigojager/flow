import type { FlowFeature } from '../types';
import { FlowStudioEChartsChartService } from './chart-service';

/** The `chart` feature: renders Chart block files (ECharts SVG, resvg PNG, self-contained HTML). */
export const chartFeature: FlowFeature = {
    id: 'chart',
    messages: {
        en: {
            title: 'Charts',
            untitled: 'Chart',
            moreRows: '… {count} more rows'
        },
        'pt-BR': {
            title: 'Gráficos',
            untitled: 'Gráfico',
            moreRows: '… mais {count} linhas'
        }
    },
    services: ctx => ({ chart: new FlowStudioEChartsChartService({ workspaceRoot: ctx.workspaceRoot }) })
};

export { FLOW_CHART_ASSETS, FLOW_CHART_PALETTES, FlowStudioEChartsChartService } from './chart-service';
