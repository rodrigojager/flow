/**
 * Third-party modules that features load only when they first do real work (rendering a chart, sending a message,
 * calling a connector, fetching a page or a feed, building an icon, generating a screen, reading or writing a
 * document, querying a database), so that starting the CLI does not load them.
 */
export const FLOW_HEAVY_MODULES = [
    'echarts',
    '@resvg/resvg-wasm',
    'grammy',
    'nodemailer',
    '@modelcontextprotocol/sdk',
    'cheerio',
    'fast-xml-parser',
    'jsonpath-plus',
    'imapflow',
    '@ngrok/ngrok',
    '@jgenui/generator',
    'pdfjs-dist',
    'mammoth',
    'exceljs',
    'pdf-lib',
    '@pdf-lib/fontkit',
    'docx',
    'pptxgenjs',
    'marked',
    'pg',
    'mssql',
    'mysql2'
] as const;

/** The heavy modules this process has loaded: those with a file under `node_modules/<name>/` in `require.cache`. */
export function loadedHeavyModules(): string[] {
    const files = Object.keys(require.cache).map(file => file.replace(/\\/g, '/'));
    return FLOW_HEAVY_MODULES.filter(name => files.some(file => file.includes(`/node_modules/${name}/`)));
}
