/** True when this process runs inside a Node single executable application (the packaged Flow runtime). */
export function isSea(): boolean {
    try { return Boolean((require('node:sea') as { isSea(): boolean }).isSea()); } catch { return false; }
}
