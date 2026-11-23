export function skipTitle(title: string, requirements: Record<string, unknown>): string {
  const missing = Object.entries(requirements)
    .filter(([, value]) => !value)
    .map(([name]) => name)
  return missing.length ? `${title}（跳过：未设置 ${missing.join('、')}）` : title
}
