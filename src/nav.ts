export type Section = 'globe' | 'universe' | 'players' | 'fantasy' | 'calendar' | 'news';

let current: Section = 'globe';

function toggleMenu(open: boolean) {
  document.getElementById('nav-links')?.classList.toggle('open', open);
  document.getElementById('nav-menu')?.setAttribute('aria-expanded', String(open));
}

export function initNav() {
  // On phones the sections sit behind a Menu button.
  document.getElementById('nav-menu')?.addEventListener('click', e => {
    toggleMenu((e.currentTarget as HTMLElement).getAttribute('aria-expanded') !== 'true');
  });
  document.addEventListener('click', e => {
    if (!(e.target as HTMLElement).closest('#nav')) toggleMenu(false);
  });

  document.querySelectorAll<HTMLButtonElement>('.nav-link').forEach(btn => {
    btn.addEventListener('click', () => {
      navigateTo(btn.dataset.section as Section);
    });
  });
}

export function navigateTo(section: Section) {
  toggleMenu(false);
  current = section;

  document.querySelectorAll<HTMLElement>('.nav-link').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.section === section);
  });

  document.querySelectorAll<HTMLElement>('.section-panel').forEach(panel => {
    panel.classList.toggle('visible', panel.id === `section-${section}`);
  });

  document.querySelectorAll<HTMLElement>('.globe-ui').forEach(el => {
    el.classList.toggle('hidden', section !== 'globe');
  });

  if (section !== 'globe') {
    document.getElementById('sidebar')?.classList.remove('open');
  }

  document.dispatchEvent(new CustomEvent('thl:navigate', { detail: section }));
}

export function getCurrentSection() {
  return current;
}
