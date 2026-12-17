/** A partir deste percentual, o Id e o banco aparecem em alerta. */
export const WARN_PERCENT = 80

const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 })

export function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`
  if (bytes < 1024 ** 4) return `${number.format(bytes / 1024 ** 3)} GB`
  return `${number.format(bytes / 1024 ** 4)} TB`
}

export function percentOf(part: number, whole: number): number {
  return whole <= 0 ? 0 : Math.min(100, (100 * part) / whole)
}
