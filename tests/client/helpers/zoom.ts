export function setZoomBox(el: HTMLElement, width: number, left = 0): void {
  Object.defineProperty(el, "clientWidth", { configurable: true, get: () => width })
  el.getBoundingClientRect = () =>
    ({ left, top: 0, width, height: 112, right: left + width, bottom: 112, x: left, y: 0, toJSON() {} }) as DOMRect
}

export const wheelEvent = (init: WheelEventInit): WheelEvent => new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })

export const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))
