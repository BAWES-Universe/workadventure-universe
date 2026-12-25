/** "212 KB", "1.4 MB": plain sizes, one decimal only where it helps. */
export function fileSize(bytes: number, locale?: string): string {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 0 : 1;
    const text = new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(
        digits === 0 ? Math.round(value) : Math.round(value * 10) / 10
    );
    return `${text} ${units[unit]}`;
}
