export const MESSAGE_PAGE = 20
export const LIST_PAGE = 50

/** Next page size when a scroll container nears its bottom. */
export const nextLimit = (shown: number, total: number, page = LIST_PAGE): number =>
  shown >= total ? shown : Math.min(total, shown + page)

/** Scroll event shape from `ui.box` `onScroll`: near-bottom when `fy >= 0.88` or within 24px. */
export function nearScrollBottom(event: { y?: number; maxY?: number; fy?: number }): boolean {
  if (event.fy !== undefined) return event.fy >= 0.88
  if (event.y !== undefined && event.maxY !== undefined) return event.maxY - event.y < 24
  return false
}
