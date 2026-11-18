import { ref, watch } from 'vue'
import { parseServerTime, type ServerTimeInput } from '@/utils/serverTime'

// Mirror MINIMUM_APPROVAL_LEAD. The server rechecks after locking the draft.
const APPROVAL_LEAD_MS = 60 * 60 * 1000
const MAX_TIMEOUT_MS = 2_147_483_647

export function billingRateApprovalDeadline(effectiveAt: ServerTimeInput): number | null {
  const effective = parseServerTime(effectiveAt)
  return effective === null ? null : effective - APPROVAL_LEAD_MS
}

export function useBillingRateApprovalWindow(effectiveTimes: () => readonly string[]) {
  const now = ref(Date.now())

  watch(effectiveTimes, (times, _previous, onCleanup) => {
    const deadlines = times.map(billingRateApprovalDeadline)
    let timer: ReturnType<typeof setTimeout> | undefined

    function refresh() {
      now.value = Date.now()
      let next = Number.POSITIVE_INFINITY
      for (const deadline of deadlines) {
        if (deadline !== null && deadline >= now.value) next = Math.min(next, deadline)
      }
      if (Number.isFinite(next)) {
        timer = setTimeout(refresh, Math.min(MAX_TIMEOUT_MS, next - now.value + 1))
      }
    }

    refresh()
    onCleanup(() => clearTimeout(timer))
  }, { immediate: true })

  function canApprove(effectiveAt: ServerTimeInput): boolean {
    const deadline = billingRateApprovalDeadline(effectiveAt)
    return deadline !== null && now.value <= deadline
  }

  function recheckApproval(effectiveAt: ServerTimeInput): boolean {
    now.value = Date.now()
    return canApprove(effectiveAt)
  }

  return { canApprove, recheckApproval }
}
