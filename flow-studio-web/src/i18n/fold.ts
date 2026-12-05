/** Lower case without accents, so "codigo" finds "Código" (accent-insensitive search, file names from flow names). */
export function fold(text: string): string {
    return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}
