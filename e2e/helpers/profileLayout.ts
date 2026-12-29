import { expect, type Locator } from "@playwright/test";

export const layoutWidths = [375, 412, 768, 820, 1024, 1280, 1440];

// Scroll each target into view and check every intermediate clipping ancestor,
// rather than accepting a page whose outer overflow happens to be hidden.
export async function contained(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  expect(
    await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.left < -1 || r.right > innerWidth + 1) return false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (/(hidden|auto|scroll|clip)/.test(style.overflowX)) {
          const b = p.getBoundingClientRect();
          if (r.left < b.left - 1 || r.right > b.right + 1) return false;
        }
      }
      return true;
    }),
  ).toBe(true);
}

export async function checkControls(scope: Locator, controls: Locator) {
  await expect
    .poll(() =>
      scope.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
    )
    .toBe(true);
  const visible = controls.filter({ visible: true });
  await expect(visible.first()).toBeVisible();
  for (const control of await visible.all()) await contained(control);
  const overlap = await visible.evaluateAll((nodes) => {
    const boxes = nodes.map((node) => node.getBoundingClientRect());
    return boxes.some((a, i) =>
      boxes
        .slice(i + 1)
        .some(
          (b) =>
            a.left < b.right - 1 &&
            b.left < a.right - 1 &&
            a.top < b.bottom - 1 &&
            b.top < a.bottom - 1,
        ),
    );
  });
  expect(overlap).toBe(false);
}
