type BillingAmount = number | string | null | undefined

const wholeCredits = new Intl.NumberFormat('zh-CN')

function exactAmount(value: BillingAmount): bigint | null {
  if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value)
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  return null
}

export function formatBillingCredits(raw: BillingAmount): string | null {
  const value = exactAmount(raw)
  if (value === null) return null
  const fraction = (value % 1000n).toString().padStart(3, '0').replace(/0+$/, '')
  const whole = wholeCredits.format(value / 1000n)
  return fraction ? whole + '.' + fraction : whole
}

export function formatBillingCash(raw: BillingAmount, unit: 'symbol' | 'yuan' = 'symbol'): string | null {
  const value = exactAmount(raw)
  if (value === null) return null
  const cents = (value % 100n).toString().padStart(2, '0')
  const amount = (value / 100n).toString() + '.' + cents
  return unit === 'yuan' ? amount + ' 元' : '¥' + amount
}
