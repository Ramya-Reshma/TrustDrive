import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/**
 * What every dealer screen must pass: nothing wider than a 320px phone, 44px tap targets and AA contrast.
 * Problems are collected, so one run lists them all.
 */
export async function checkScreen(page: Page, name: string) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const found = await page.evaluate(() => {
    const problems: string[] = [];
    const wide = document.documentElement.scrollWidth;
    if (wide > 320) {
      const widest = [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => e.getBoundingClientRect().right > 321).slice(-1)[0];
      problems.push(`${wide}px wide (${widest?.tagName.toLowerCase()} "${widest?.textContent?.trim().slice(0, 30)}")`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary')) {
      // A hidden file input or a small tick box is tapped through its label.
      const target = el instanceof HTMLInputElement && ['file', 'checkbox', 'radio'].includes(el.type) ? (el.closest('label') ?? el) : el;
      const box = target.getBoundingClientRect();
      const style = getComputedStyle(target);
      if (!box.width || !box.height || style.visibility === 'hidden' || target.closest('nextjs-portal')) continue;
      // A link inside a sentence follows the text (WCAG 2.5.8).
      if (el.tagName === 'A' && style.display === 'inline' && (el.parentElement?.textContent?.trim().length ?? 0) > (el.textContent?.trim().length ?? 0)) continue;
      if (box.height < 43.5 || box.width < 43.5) problems.push(`small tap target ${Math.round(box.width)}x${Math.round(box.height)}: ${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"`);
    }
    return problems;
  });
  const axe = await new AxeBuilder({ page }).exclude('nextjs-portal').withRules(['color-contrast', 'label', 'button-name', 'link-name', 'image-alt']).analyze();
  for (const v of axe.violations) for (const n of v.nodes) found.push(`${v.id}: ${n.html.replace(/\s+/g, ' ').slice(0, 110)} ${n.any[0]?.message.slice(0, 110) ?? ''}`);
  await page.setViewportSize(before);
  expect.soft([...new Set(found)], `${name} on a small phone`).toEqual([]);
}
