// Machine-managed Orion overlay (Task 10E STEP 3) — wired via
// `setupFiles` in vitest.config.ts. Radix primitives (`<Select>`,
// `<Tabs>`) call `ResizeObserver` and `matchMedia` on mount, neither of
// which jsdom implements — without these polyfills every workspace render
// test crashes with "ResizeObserver is not defined".
import "@testing-library/jest-dom/vitest";

class ResizeObserverStub {
  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}
}

Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  writable: true,
  value: ResizeObserverStub,
});

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  });
}
