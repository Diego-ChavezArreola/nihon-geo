// Swipeable photo carousel (scroll-snap) with arrows, dots, caption and per-image credit.
import { h, esc } from './ui';
import { icon } from './icons';
import { wikiImg, commonsPage, type WikiImg } from './data';

export interface Slide { src: string; srcset?: string; caption?: string; credit?: string }

export function slidesFromWiki(imgs: WikiImg[]): Slide[] {
  return imgs.map((img) => ({
    src: wikiImg(img, 500),
    srcset: `${wikiImg(img, 500)} 500w, ${wikiImg(img, 960)} 960w`,
    caption: img.c,
    credit: commonsPage(img),
  }));
}

export function carousel(slides: Slide[], alt: string): HTMLElement {
  if (!slides.length) return h('<div class="carousel empty"></div>');
  const el = h(`<div class="carousel" tabindex="-1">
    <div class="cr-track">${slides
      .map((s, i) => `<figure class="cr-slide"><img ${i < 2 ? '' : 'loading="lazy"'} decoding="async" src="${s.src}" ${s.srcset ? `srcset="${s.srcset}" sizes="420px"` : ''} alt="${esc(alt)}" draggable="false"></figure>`)
      .join('')}</div>
    ${slides.length > 1 ? `<button class="cr-btn cr-prev" title="前へ">${icon('arrow', 'flip')}</button><button class="cr-btn cr-next" title="次へ">${icon('arrow')}</button>` : ''}
    <div class="cr-bottom">
      <span class="cr-cap"></span>
      ${slides.length > 1 ? `<span class="cr-dots">${slides.map((_, i) => `<i data-i="${i}"></i>`).join('')}</span>` : ''}
      <a class="cr-credit" target="_blank" rel="noopener">Wikimedia Commons</a>
    </div>
  </div>`);
  const track = el.querySelector('.cr-track') as HTMLElement;
  const cap = el.querySelector('.cr-cap') as HTMLElement;
  const credit = el.querySelector('.cr-credit') as HTMLAnchorElement;
  const dots = [...el.querySelectorAll('.cr-dots i')];
  let idx = -1;
  const update = () => {
    const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    if (i === idx) return;
    idx = i;
    dots.forEach((d, j) => d.classList.toggle('on', j === i));
    cap.textContent = slides[i]?.caption ?? '';
    if (slides[i]?.credit) { credit.href = slides[i].credit!; credit.style.display = ''; } else credit.style.display = 'none';
    el.querySelector('.cr-prev')?.classList.toggle('off', i === 0);
    el.querySelector('.cr-next')?.classList.toggle('off', i === slides.length - 1);
  };
  const go = (i: number) => track.scrollTo({ left: Math.max(0, Math.min(slides.length - 1, i)) * track.clientWidth, behavior: 'smooth' });
  track.addEventListener('scroll', update, { passive: true });
  el.querySelector('.cr-prev')?.addEventListener('click', () => go(idx - 1));
  el.querySelector('.cr-next')?.addEventListener('click', () => go(idx + 1));
  el.querySelector('.cr-dots')?.addEventListener('click', (e) => {
    const d = (e.target as HTMLElement).closest('i') as HTMLElement | null;
    if (d) go(Number(d.dataset.i));
  });
  // broken / missing images drop out of the strip
  el.querySelectorAll('img').forEach((img) => img.addEventListener('error', () => {
    const fig = img.closest('figure')!;
    const i = [...track.children].indexOf(fig);
    fig.remove();
    dots[i]?.remove();
    slides.splice(i, 1);
    dots.splice(i, 1);
    if (!slides.length) el.remove();
    idx = -1;
    update();
  }));
  (el as HTMLElement & { step?: (d: number) => void }).step = (d: number) => go(idx + d);
  requestAnimationFrame(update);
  return el;
}

/** Step the first carousel inside `root` (keyboard ← / →). */
export function stepCarousel(root: Element | null, d: number): boolean {
  const c = root?.querySelector('.carousel') as (HTMLElement & { step?: (d: number) => void }) | null;
  if (!c?.step) return false;
  c.step(d);
  return true;
}
