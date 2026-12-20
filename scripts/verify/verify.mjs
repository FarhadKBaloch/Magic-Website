// Checks the Farhad Baloch site in a browser. Never submits a form.
//
// SITE_URL       Which copy to open. Defaults to https://farhadbaloch.com/
//                Pull requests set this to a local server of the repo.
// EVIDENCE_DIR   Where screenshots and results.json are written.
// CHROME         Optional path to a Chrome or Chromium binary.
//
// On a computer with Google Chrome installed, that Chrome is used.
// In GitHub Actions (CI=true) the Chromium installed by the workflow is used.
import { chromium } from 'playwright';
import fs from 'fs';

const EXPECTED_CHECKS = 54;
const BASE = process.env.SITE_URL || 'https://farhadbaloch.com/';
const BASE_ORIGIN = new URL(BASE).origin;
const EV = process.env.EVIDENCE_DIR || './evidence';
const LIVE_HOSTS = new Set(['farhadbaloch.com', 'www.farhadbaloch.com']);

fs.mkdirSync(EV, { recursive: true });
const results = [];
const rec = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
};

const runtimeErrors = [];
let watchedPages = 0;

function isThirdPartyUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  try {
    return new URL(url.replace(/:\d+(?::\d+)?$/, '')).origin !== BASE_ORIGIN;
  } catch {
    return false;
  }
}

function isThirdPartyError(err) {
  const stackUrls = [...String(err && err.stack || '').matchAll(/https?:\/\/[^\s)'"`]+/g)].map((m) => m[0]);
  return stackUrls.length > 0 && stackUrls.every((u) => isThirdPartyUrl(u));
}

function formatConsoleLocation(loc) {
  if (!loc || !loc.url) return '';
  let label = loc.url;
  try {
    const u = new URL(loc.url);
    if (u.origin === BASE_ORIGIN) label = u.pathname + u.search;
  } catch {}
  if (loc.lineNumber > 0 || loc.columnNumber > 0) {
    return `${label}:${loc.lineNumber + 1}:${loc.columnNumber + 1}`;
  }
  return label;
}

function watchRuntimeErrors(page, label) {
  watchedPages += 1;
  page.on('pageerror', (err) => {
    if (isThirdPartyError(err)) return;
    const message = err && err.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
    const firstFrame = String(err && err.stack || '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.includes(BASE_ORIGIN));
    const where = firstFrame ? firstFrame.replace(BASE_ORIGIN, '') : '';
    runtimeErrors.push({ label, kind: 'pageerror', text: message, where });
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const loc = msg.location();
    if (isThirdPartyUrl(loc && loc.url)) return;
    runtimeErrors.push({
      label,
      kind: 'console.error',
      text: msg.text(),
      where: formatConsoleLocation(loc),
    });
  });
}

function formatRuntimeErrors(errors) {
  const grouped = new Map();
  for (const e of errors) {
    const key = `${e.kind}\0${e.text}\0${e.where}`;
    if (!grouped.has(key)) grouped.set(key, { ...e, labels: new Set() });
    grouped.get(key).labels.add(e.label);
  }
  const items = [...grouped.values()].map((g) => {
    const labels = [...g.labels];
    const pages = labels.length <= 3
      ? labels.join(', ')
      : `${labels.slice(0, 2).join(', ')}, +${labels.length - 2} more`;
    const loc = g.where ? ` (${g.where})` : '';
    return `${g.kind} [${pages}]: ${g.text}${loc}`;
  });
  const shown = items.slice(0, 5).join('; ');
  const extra = items.length > 5 ? `; +${items.length - 5} more` : '';
  return `${shown}${extra} (fix the uncaught JS error, console.error, or broken local resource in index.html or 404.html)`;
}

function parseSrcset(srcset) {
  return (srcset || '')
    .split(',')
    .map((part) => part.trim().split(/\s+/)[0])
    .filter(Boolean);
}

// Labels, headings, paragraphs, and links in the sections that were centered on desktop.
// Hidden thanks and error copy stay centered, so they are not part of the section alignment.
const TEXT_SECTIONS = [
  '.intro', '.intro .section-label', '.intro .section-heading', '.intro p',
  '.performances', '.performances .section-label', '.performances .section-heading', '.performances p',
  '.reel', '.reel .section-label', '.reel .section-heading', '.reel-note', '.reel-link',
  '.newsletter', '.newsletter .section-heading', '.newsletter p',
];
const PHONE_BUTTONS = [
  '.btn-primary', '.btn-outline', '.nav-contact',
  '.contact-form button', '.newsletter-form button',
];

async function checkNavContact(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('nav a.nav-contact');
    if (!btn) {
      return { present: false, visible: false, bg: null, href: null, targetHasForm: false };
    }
    const box = btn.getBoundingClientRect();
    const style = getComputedStyle(btn);
    const visible = style.display !== 'none'
      && style.visibility !== 'hidden'
      && parseFloat(style.opacity) > 0
      && box.width > 0
      && box.height > 0;
    const href = btn.getAttribute('href');
    const targetHasForm = !!(href && href.startsWith('#') && document.querySelector(`${href} form.contact-form`));
    return { present: true, visible, bg: style.backgroundColor, href, targetHasForm };
  });
}

function formatNavContactDetail(info) {
  if (!info.present) return 'missing nav a.nav-contact (keep the red Contact button in <nav> in index.html)';
  const issues = [];
  if (!info.visible) issues.push('not visible');
  if (info.bg !== 'rgb(155, 53, 53)') issues.push(`bg=${info.bg} (expected rgb(155, 53, 53))`);
  if (!info.targetHasForm) issues.push(`href=${info.href} does not target a section with form.contact-form`);
  return issues.length
    ? `${issues.join('; ')} (keep nav a.nav-contact visible, #9b3535, linking to #contact in index.html)`
    : `bg=${info.bg}, href=${info.href}`;
}

const HERO_SCREENS = [
  { width: 375, height: 812 },
  { width: 414, height: 896 },
  { width: 1440, height: 900 },
];

async function heroStrength(page) {
  await page.evaluate(() => new Promise((resolve) => {
    const el = document.querySelector('.hero-content');
    const running = el ? el.getAnimations().filter((anim) => anim.playState !== 'finished') : [];
    if (!running.length) {
      setTimeout(resolve, 1500);
      return;
    }
    Promise.all(running.map((anim) => anim.finished.then(() => {}))).then(resolve);
  }));
  const hero = await page.evaluate(() => {
    const el = document.querySelector('.hero');
    return { top: el.offsetTop, height: el.offsetHeight };
  });
  const rows = [];
  for (const frac of [0, 0.3, 0.6]) {
    const y = frac === 0 ? 0 : hero.top + hero.height * frac;
    await page.evaluate((scrollY) => window.scrollTo(0, scrollY), y);
    let opacity = '';
    let steady = 0;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && steady < 240) {
      const next = await page.evaluate(() => getComputedStyle(document.querySelector('.hero-content')).opacity);
      steady = next === opacity ? steady + 80 : 0;
      opacity = next;
      await page.waitForTimeout(80);
    }
    rows.push(await page.evaluate((frac) => {
      const painted = (el) => {
        let value = 1;
        for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
          const part = parseFloat(getComputedStyle(node).opacity);
          if (!Number.isNaN(part)) value *= part;
        }
        return value;
      };
      const onScreen = (el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.bottom > 0 && box.top < window.innerHeight;
      };
      const name = document.querySelector('.hero h1');
      const book = document.querySelector('.hero .btn-primary');
      return {
        frac,
        name: painted(name),
        book: painted(book),
        nameOn: onScreen(name),
        bookOn: onScreen(book),
      };
    }, frac));
  }
  return rows;
}

async function alignmentReport(page, expected) {
  return page.evaluate(({ sels, expected }) => {
    const skip = (el) => el.matches('.form-error, .form-thanks')
      || !!el.closest('.form-error, .form-thanks')
      || el.hasAttribute('hidden')
      || getComputedStyle(el).display === 'none';
    return sels.map((sel) => {
      const els = [...document.querySelectorAll(sel)].filter((el) => !skip(el));
      if (!els.length) return { sel, ok: false, detail: 'missing' };
      const bad = els
        .map((el, i) => ({ i, align: getComputedStyle(el).textAlign }))
        .filter((row) => row.align !== expected);
      return {
        sel,
        ok: bad.length === 0,
        detail: bad.length ? bad.map((row) => `${row.i}:${row.align}`).join(',') : `${els.length} ${expected}`,
      };
    });
  }, { sels: TEXT_SECTIONS, expected });
}

// Always read the body. Leaving a response unread makes Node 22 on GitHub
// Actions crash in its HTTP parser (assert(!this.paused)) and skip the checks.
async function request(url) {
  const response = await fetch(url);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get('content-type') || '',
    size: bytes.byteLength,
    text: new TextDecoder().decode(bytes),
  };
}

function resolveExecutable() {
  if (process.env.CHROME) {
    if (!fs.existsSync(process.env.CHROME)) {
      throw new Error(`CHROME=${process.env.CHROME} does not exist`);
    }
    return process.env.CHROME;
  }
  // The workflow installs Playwright's Chromium. Prefer it whenever CI is set,
  // so a distro Chrome on the runner cannot skip that browser.
  if (process.env.CI === 'true') return undefined;
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
  ];
  return candidates.find((p) => fs.existsSync(p));
}

let browser;
try {
  const executablePath = resolveExecutable();
  console.log(`Checking ${BASE}`);
  console.log(executablePath ? `Browser: ${executablePath}` : 'Browser: Playwright Chromium');
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  // 1. Pages and assets up
  const urls = [BASE, new URL('favicon.svg', BASE).href, new URL('images/farhad-baloch.jpg', BASE).href];
  let fav = '';
  for (const u of urls) {
    const r = await request(u);
    if (u === urls[1]) fav = r.text;
    rec(`HTTP 200: ${u}`, r.status === 200, `status ${r.status}`);
  }
  rec('Favicon is the FB card mark (SVG with red #9b3535 dot)', /<svg/i.test(fav) && /#9b3535/i.test(fav));

  {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      javaScriptEnabled: false,
    });
    const njs = await context.newPage();
    watchRuntimeErrors(njs, 'desktop-nojs');
    await njs.goto(BASE, { waitUntil: 'load' });
    const report = await njs.evaluate(() => {
      const rows = [...document.querySelectorAll('.reveal')].map((el) => {
        const style = getComputedStyle(el);
        const visible = !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        return { opacity: style.opacity, visible };
      });
      return { htmlClass: document.documentElement.className, rows };
    });
    const hidden = report.rows.filter((row) => row.opacity !== '1' || !row.visible);
    rec(
      'Sections below the hero are visible with JavaScript off',
      report.rows.length >= 10 && hidden.length === 0,
      `${report.rows.length} reveal blocks, ${hidden.length} not fully visible, html class="${report.htmlClass}"`,
    );
    await njs.screenshot({ path: `${EV}/nojs-desktop-full.png`, fullPage: true });
    await context.close();
  }

  // Desktop
  const d = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  watchRuntimeErrors(d, 'desktop');
  await d.goto(BASE, { waitUntil: 'networkidle' });
  rec('Favicon link in <head>', await d.locator('link[rel="icon"][href*="favicon.svg"]').count() > 0);
  const mark = d.locator('nav .nav-mark svg');
  rec('Tilted FB card logo visible top left', await mark.isVisible() && await mark.locator('circle[fill="#9b3535"]').count() > 0);
  {
    const logoParity = await d.evaluate((faviconMarkup) => {
      const parseMark = (svg) => {
        if (!svg) return null;
        const cardGroup = [...svg.querySelectorAll('g')].find((g) => (g.getAttribute('transform') || '').includes('rotate('));
        if (!cardGroup) return null;
        const shapes = [...cardGroup.children].map((el) => ({
          tag: el.tagName.toLowerCase(),
          attrs: [...el.attributes]
            .map((a) => [a.name, a.value.trim().replace(/\s+/g, ' ')])
            .sort(([a], [b]) => a.localeCompare(b)),
        }));
        return {
          transform: (cardGroup.getAttribute('transform') || '').trim().replace(/\s+/g, ' '),
          shapes,
        };
      };
      const favDoc = new DOMParser().parseFromString(faviconMarkup, 'image/svg+xml');
      if (favDoc.querySelector('parsererror')) return { ok: false, detail: 'favicon.svg failed to parse as XML' };
      const favSvg = favDoc.documentElement;
      const navSvg = document.querySelector('nav .nav-mark svg');
      const bgRect = [...favSvg.children].find((el) => el.tagName.toLowerCase() === 'rect');
      const bgFill = (bgRect?.getAttribute('fill') || '').trim().toLowerCase();
      const bgRx = parseFloat(bgRect?.getAttribute('rx') || '0');
      const hasDarkRoundedBg = !!bgRect && bgFill === '#0a0a09' && bgRx > 0;
      const favMark = parseMark(favSvg);
      const navMark = parseMark(navSvg);
      const marksMatch = !!favMark && !!navMark && JSON.stringify(favMark) === JSON.stringify(navMark);
      const issues = [];
      if (!hasDarkRoundedBg) {
        issues.push(`favicon.svg missing dark #0a0a09 rounded-square background <rect> (found fill=${bgFill || 'none'}, rx=${bgRx})`);
      }
      if (!marksMatch) {
        issues.push('nav .nav-mark svg mark does not match favicon.svg');
      }
      return {
        ok: issues.length === 0,
        detail: issues.length
          ? `${issues.join('; ')} (keep nav .nav-mark svg in index.html aligned with favicon.svg and keep the dark rounded background rect in favicon.svg for light tabs)`
          : `marks match (${navMark.shapes.length} elements), favicon bg=#0a0a09 rx=${bgRx}`,
      };
    }, fav);
    rec(
      'Header logo mark matches favicon.svg (with dark rounded tab background on favicon)',
      logoParity.ok,
      logoParity.detail,
    );
  }
  {
    const contactBtn = await checkNavContact(d);
    rec(
      'Desktop red Contact button visible, #9b3535, links to form',
      contactBtn.present && contactBtn.visible && contactBtn.bg === 'rgb(155, 53, 53)' && contactBtn.targetHasForm,
      formatNavContactDetail(contactBtn),
    );
  }
  {
    const navState = await d.evaluate(() => {
      const navLinks = document.querySelectorAll('.nav-links').length;
      const extraLinks = [...document.querySelectorAll('nav a')]
        .filter((a) => !a.matches('.nav-mark, .nav-contact'))
        .filter((a) => {
          const style = getComputedStyle(a);
          const box = a.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
        })
        .map((a) => a.textContent.trim() || a.getAttribute('href') || a.className);
      return { navLinks, extraLinks };
    });
    const headerIssues = [];
    if (navState.navLinks > 0) headerIssues.push(`${navState.navLinks} .nav-links element(s)`);
    if (navState.extraLinks.length > 0) headerIssues.push(`extra visible nav link(s): ${navState.extraLinks.join(', ')}`);
    rec(
      'Header has no .nav-links menu (only logo and red Contact button)',
      headerIssues.length === 0,
      headerIssues.length
        ? `${headerIssues.join('; ')} (remove .nav-links and extra links from <nav> in index.html)`
        : '0 .nav-links, 0 extra visible links',
    );
  }
  await d.screenshot({ path: `${EV}/desktop-top.png` });
  const pos = await d.$eval('#nav', e => getComputedStyle(e).position);
  await d.mouse.wheel(0, 1500);
  await d.waitForTimeout(800);
  const navBottom = await d.$eval('#nav', e => e.getBoundingClientRect().bottom);
  rec('Header scrolls away (not sticky/fixed)', !['fixed', 'sticky'].includes(pos) && navBottom <= 0, `position=${pos}, nav bottom after scroll=${Math.round(navBottom)}`);
  await d.screenshot({ path: `${EV}/desktop-scrolled.png` });

  const contactText = await d.locator('#contact').innerText();
  rec('Contact shows 832-302-1130', contactText.includes('832-302-1130'));
  rec('Contact shows farhadkbaloch@gmail.com', contactText.includes('farhadkbaloch@gmail.com'));
  const act = await d.$eval('#contact form.contact-form', f => [f.getAttribute('action'), f.method]);
  rec('Contact form posts to FormSubmit for farhadkbaloch@gmail.com (not submitted)', act[0] === 'https://formsubmit.co/farhadkbaloch@gmail.com' && act[1] === 'post', act.join(' '));
  {
    const company = await d.evaluate(() => {
      const el = document.querySelector('#contact form.contact-form input[name="Company"]');
      if (!el) return null;
      return {
        required: el.required || el.hasAttribute('required'),
        ariaRequired: el.getAttribute('aria-required'),
        placeholder: el.getAttribute('placeholder') || '',
      };
    });
    const companyOk = !!company
      && !company.required
      && company.ariaRequired !== 'true'
      && !company.placeholder.includes('*');
    rec(
      'Booking form Company field is optional',
      companyOk,
      !company
        ? 'missing input[name="Company"] in #contact form.contact-form (restore optional Company input in index.html)'
        : companyOk
          ? `required=false, placeholder=${JSON.stringify(company.placeholder)}`
          : `required=${company.required}, aria-required=${company.ariaRequired}, placeholder=${JSON.stringify(company.placeholder)} (remove required and "*" from input[name="Company"] in index.html)`,
    );
  }
  {
    const news = await d.evaluate(() => {
      const form = document.querySelector('form.newsletter-form');
      if (!form) return null;
      return {
        action: form.getAttribute('action'),
        method: form.method,
        hasEmail: !!form.querySelector('input[type="email"][name="email"][required]'),
        hasSubmit: !!form.querySelector('button[type="submit"]'),
      };
    });
    const newsIssues = [];
    if (!news) {
      newsIssues.push('missing form.newsletter-form');
    } else {
      if (news.action !== 'https://formsubmit.co/farhadkbaloch@gmail.com') {
        newsIssues.push(`action=${news.action}`);
      }
      if (news.method !== 'post') {
        newsIssues.push(`method=${news.method}`);
      }
      if (!news.hasEmail) newsIssues.push('missing required input[type="email"][name="email"]');
      if (!news.hasSubmit) newsIssues.push('missing button[type="submit"]');
    }
    rec(
      'Newsletter form posts to FormSubmit for farhadkbaloch@gmail.com (not submitted)',
      newsIssues.length === 0,
      newsIssues.length
        ? `${newsIssues.join('; ')} (set form.newsletter-form action="https://formsubmit.co/farhadkbaloch@gmail.com" method="POST" in index.html)`
        : `${news.action} ${news.method}`,
    );
  }
  {
    const ref = await d.$eval('input[name="Referral"]', (el) => ({
      name: el.getAttribute('name'),
      placeholder: el.getAttribute('placeholder'),
      aria: el.getAttribute('aria-label'),
    }));
    const oldWording = await d.evaluate(() => document.documentElement.innerHTML.includes('How did you hear about Farhad'));
    rec(
      'Referral field asks "How did you hear about me?"',
      ref.name === 'Referral' && ref.placeholder === 'How did you hear about me?' && ref.aria === 'How did you hear about me?' && !oldWording,
      `placeholder=${ref.placeholder}; aria=${ref.aria}; old wording present=${oldWording}`,
    );
  }
  {
    const heroBits = await d.evaluate(() => ({
      scrollLine: document.querySelectorAll('.scroll-line, .scroll-hint, .hero-scroll, .hero-scroll-line, .scroll-indicator').length,
      specks: !!document.querySelector('#hero canvas.mg-field, .hero canvas.mg-field'),
    }));
    rec(
      'Bouncing hero scroll line is absent; drifting specks canvas is present',
      heroBits.scrollLine === 0 && heroBits.specks,
      `scroll-line nodes=${heroBits.scrollLine}, mg-field=${heroBits.specks}`,
    );
  }
  for (const [label, sel] of [['YouTube', 'iframe[src*="youtube"]'], ['Facebook', 'iframe[src*="facebook.com/plugins/video"]']]) {
    if (await d.locator(sel).count() > 0) {
      rec(`${label} embed present`, true, 'iframe already loaded');
      continue;
    }
    const pv = d.locator(label === 'YouTube' ? '[data-embed*="youtube"]' : '[data-embed*="facebook.com/plugins/video"]').first();
    if (!(await pv.count())) {
      rec(`${label} embed present`, false, 'no iframe and no data-embed preview');
      continue;
    }
    await pv.scrollIntoViewIfNeeded();
    await pv.click();
    let ok = false;
    try {
      await d.locator(sel).first().waitFor({ state: 'attached', timeout: 8000 });
      ok = true;
    } catch {}
    rec(`${label} embed present (click-to-play loads iframe)`, ok);
  }
  await d.screenshot({ path: `${EV}/desktop-videos-clicked.png` });
  {
    const u = new URL('404.html', BASE).href;
    const r = await request(u);
    const p4 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    watchRuntimeErrors(p4, '404.html');
    await p4.goto(u, { waitUntil: 'networkidle' });
    const t = await p4.evaluate(() => document.body.innerText);
    const branded = /Farhad Baloch/i.test(t + ' ' + await p4.title()) || await p4.locator('svg circle[fill="#9b3535"]').count() > 0;
    const home = await p4.$$eval('a[href]', as => as.some(a => {
      const h = a.getAttribute('href');
      return h === '/' || /^https:\/\/farhadbaloch\.com\/?$/.test(h);
    }));
    rec('404.html loads, is branded, links home', r.status === 200 && branded && home, `status ${r.status}, branded=${branded}, homeLink=${home}`);
    const refs = await p4.evaluate(() => {
      const fromSrcset = (el) => (el.getAttribute('srcset') || '')
        .split(',')
        .map((part) => part.trim().split(/\s+/)[0])
        .filter(Boolean)
        .map((url) => ({ isIcon: false, url }));
      return [
        ...[...document.querySelectorAll('link[href]')].map((el) => ({
          isIcon: /\bicon\b/i.test(el.rel),
          url: el.getAttribute('href'),
        })),
        ...[...document.querySelectorAll('img[src], script[src], source[src]')].map((el) => ({
          isIcon: false,
          url: el.getAttribute('src'),
        })),
        ...[...document.querySelectorAll('img[srcset], source[srcset]')].flatMap(fromSrcset),
        ...[...document.querySelectorAll('a[href]')].map((el) => ({
          isIcon: false,
          url: el.getAttribute('href'),
        })),
      ];
    });
    const iconRefs = refs.filter((ref) => ref.isIcon);
    const bad404 = [];
    const checked404 = new Set();
    if (!iconRefs.length) bad404.push('missing icon links');
    for (const ref of refs) {
      const val = (ref.url || '').trim();
      if (!val || /^https?:\/\//i.test(val) || /^(mailto|tel|data):/i.test(val) || val.startsWith('#') || val.startsWith('//')) continue;
      if (!val.startsWith('/')) {
        bad404.push(`${val} (use root-relative /${val.replace(/^(\.\.?\/)+/, '')})`);
        continue;
      }
      const key = `${ref.isIcon ? 'icon:' : ''}${val}`;
      if (checked404.has(key)) continue;
      checked404.add(key);
      const res = await request(new URL(val, BASE));
      if (res.status !== 200) {
        bad404.push(`${val} -> ${res.status}`);
      } else if (ref.isIcon && !/^image\//i.test(res.contentType)) {
        bad404.push(`${val} -> ${res.contentType || 'no content-type'}`);
      }
    }
    rec(
      '404.html uses root-relative paths for all local icons, assets, and links',
      bad404.length === 0,
      bad404.length ? bad404.join('; ') : `${iconRefs.length} icons, ${checked404.size} local paths checked`,
    );
    await p4.screenshot({ path: `${EV}/404.png` });
    await p4.close();
  }

  const ph = await d.$$eval('.is-placeholder', els => els.map(e => ({ t: e.tagName, c: e.className, vis: !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) })));
  const shown = ph.filter(p => p.vis);
  {
    const txt = await d.evaluate(() => document.body.innerText);
    const bad = ['Client Logo', 'Client Name', 'Corporate Clients'].filter(s => txt.includes(s));
    rec('Placeholders not published', shown.length === 0 && bad.length === 0, `${ph.length} live placeholder elements, ${shown.length} visible, leftover text: ${bad.join(',') || 'none'}`);
  }
  const brand = await d.locator('.nav-logo').isVisible();
  rec('Old "Farhad Baloch" text brand stays hidden', !brand);

  const vis = await d.evaluate(() => document.body.innerText);
  const title = await d.title();
  const dashes = [...(vis + ' ' + title).matchAll(/.{0,30}\u2014.{0,30}/g)].map(m => m[0]);
  rec('No em dashes in visible text', dashes.length === 0, dashes.slice(0, 3).join(' | '));

  const links = await d.$$eval('a[href]', as => as.map(a => a.getAttribute('href')));
  const bad = [];
  for (const h of new Set(links)) {
    if (h === '#') continue;
    if (h.startsWith('#')) {
      if (!(await d.locator(`[id="${h.slice(1)}"]`).count())) bad.push(h);
      continue;
    }
    if (/^(mailto|tel):/.test(h)) continue;
    const u = new URL(h, BASE);
    if (u.host === new URL(BASE).host) {
      const r = await request(u);
      if (r.status !== 200) bad.push(`${h} -> ${r.status}`);
    }
  }
  rec('Internal links not broken', bad.length === 0, bad.join(', '));

  {
    const picIssues = [];
    const picChecked = [];
    const picLocators = d.locator('picture');
    const picCount = await picLocators.count();
    let totalSources = 0;
    const fetchedSources = new Map();

    if (picCount === 0) {
      picIssues.push('no <picture> element found (keep <picture><source srcset="images/farhad-baloch.webp" type="image/webp"> in index.html)');
    }

    for (let i = 0; i < picCount; i += 1) {
      const pic = picLocators.nth(i);
      const info = await pic.evaluate((el) => {
        if (el.closest('.is-placeholder')) return { skipped: true };
        const sources = [...el.querySelectorAll('source')].map((s) => ({
          srcset: s.getAttribute('srcset') || '',
          type: (s.getAttribute('type') || '').trim().toLowerCase(),
          mediaMatches: !s.getAttribute('media') || window.matchMedia(s.getAttribute('media')).matches,
        }));
        const img = el.querySelector('img');
        return {
          skipped: false,
          sources,
          hasImg: !!img,
        };
      });
      if (info.skipped) continue;
      if (!info.sources.length) {
        picIssues.push(`<picture>[${i}] has no <source> element (add <source srcset="images/farhad-baloch.webp" type="image/webp"> in index.html)`);
      }

      const matchingSourceUrls = new Set();
      for (const src of info.sources) {
        totalSources += 1;
        const candidates = parseSrcset(src.srcset);
        if (!candidates.length) {
          picIssues.push(`<picture>[${i}] <source> has empty srcset (set a valid image path in <source srcset> in index.html)`);
          continue;
        }
        for (const raw of candidates) {
          if (/^data:/i.test(raw)) continue;
          let resolved;
          try {
            resolved = new URL(raw, BASE);
          } catch {
            picIssues.push(`<picture>[${i}] invalid <source srcset> URL "${raw}" (fix <source srcset> in index.html)`);
            continue;
          }
          if (src.mediaMatches && (!src.type || ['image/webp', 'image/avif', 'image/png', 'image/jpeg'].includes(src.type))) {
            matchingSourceUrls.add(resolved.href);
          }
          const isLocal = resolved.origin === BASE_ORIGIN || LIVE_HOSTS.has(resolved.hostname);
          if (!isLocal) continue;
          const fetchUrl = LIVE_HOSTS.has(resolved.hostname)
            ? new URL(resolved.pathname + resolved.search, BASE)
            : resolved;
          let res = fetchedSources.get(fetchUrl.href);
          if (!res) {
            res = await request(fetchUrl);
            fetchedSources.set(fetchUrl.href, res);
          }
          const mime = res.contentType.split(';')[0].trim().toLowerCase();
          if (res.status !== 200) {
            picIssues.push(`${raw} -> HTTP ${res.status} (fix <source srcset="${raw}"> in index.html or restore the asset file)`);
          } else if (!/^image\//i.test(mime)) {
            picIssues.push(`${raw} -> content-type "${res.contentType || 'missing'}" (expected image/*; fix <source srcset="${raw}"> or asset file)`);
          } else if (src.type && mime !== src.type) {
            picIssues.push(`${raw} -> content-type "${mime}" does not match <source type="${src.type}"> (align <source type> and asset format in index.html)`);
          } else if (res.size === 0) {
            picIssues.push(`${raw} -> empty 0-byte response (replace the empty image file)`);
          } else {
            picChecked.push(`${raw} (${res.status} ${mime})`);
          }
        }
      }

      if (!info.hasImg) {
        picIssues.push(`<picture>[${i}] is missing fallback <img> (add <img> inside <picture> in index.html)`);
        continue;
      }

      const imgLoc = pic.locator('img').first();
      await imgLoc.scrollIntoViewIfNeeded();
      await imgLoc.evaluate((img) => new Promise((resolve) => {
        const done = () => resolve();
        const settle = () => {
          if (img.naturalWidth > 0 && typeof img.decode === 'function') {
            img.decode().then(done, done);
          } else {
            done();
          }
        };
        if (img.complete && img.currentSrc) {
          settle();
          return;
        }
        const timer = setTimeout(done, 5000);
        const finish = () => {
          clearTimeout(timer);
          settle();
        };
        img.addEventListener('load', finish, { once: true });
        img.addEventListener('error', finish, { once: true });
      }));

      const render = await imgLoc.evaluate((img) => {
        const box = img.getBoundingClientRect();
        return {
          complete: img.complete,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          currentSrc: img.currentSrc,
          width: Math.round(box.width),
          height: Math.round(box.height),
        };
      });

      if (!render.complete || render.naturalWidth === 0 || render.naturalHeight === 0) {
        picIssues.push(`<picture>[${i}] failed to render in browser (currentSrc=${render.currentSrc || 'none'}, natural=${render.naturalWidth}x${render.naturalHeight}; fix <source srcset> and fallback <img> in index.html)`);
      } else if (render.width === 0 || render.height === 0) {
        picIssues.push(`<picture>[${i}] rendered at 0x0 (${render.width}x${render.height}; check image sizing CSS in index.html)`);
      } else if (matchingSourceUrls.size > 0 && !matchingSourceUrls.has(render.currentSrc)) {
        picIssues.push(`<picture>[${i}] rendered "${render.currentSrc}" instead of matching <source> (${[...matchingSourceUrls].join(', ')}; check <source srcset> and type in index.html)`);
      } else {
        picChecked.push(`rendered ${render.naturalWidth}x${render.naturalHeight} via ${render.currentSrc.replace(BASE_ORIGIN, '')}`);
      }
    }

    if (picCount > 0 && totalSources === 0 && picIssues.length === 0) {
      picIssues.push('no <picture><source> assets found (keep <source srcset="images/farhad-baloch.webp" type="image/webp"> in index.html)');
    }

    rec(
      'Picture <source srcset> local assets return 200 image/* and render',
      picIssues.length === 0,
      picIssues.length ? picIssues.join('; ') : picChecked.join('; '),
    );
  }

  {
    const rows = await alignmentReport(d, 'center');
    const failed = rows.filter((row) => !row.ok);
    rec(
      'Desktop intro, performances, video, and newsletter stay centered',
      rows.every((row) => row.ok),
      failed.length ? failed.map((row) => `${row.sel} (${row.detail})`).join('; ') : `${rows.length} selectors`,
    );
  }

  // SEO checks
  const meta = async (sel) => d.$$eval(sel, els => els.map(e => e.getAttribute('content')));
  const can = await d.$$eval('link[rel="canonical"]', els => els.map(e => e.getAttribute('href')));
  rec('SEO: exactly one canonical -> https://farhadbaloch.com/', can.length === 1 && can[0] === 'https://farhadbaloch.com/', `found ${JSON.stringify(can)}`);
  const og = {};
  for (const k of ['title', 'description', 'url', 'type', 'image']) og[k] = (await meta(`meta[property="og:${k}"]`))[0];
  const missing = Object.entries(og).filter(([, v]) => !v).map(([k]) => 'og:' + k);
  rec('SEO: og:title/description/url/type/image present', missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : '');
  // The tag must stay an absolute URL (that is what crawlers read).
  // When that URL points at farhadbaloch.com, download the file from the server
  // under test. A pull request is then judged by its own image, and a live run
  // still downloads from the live site.
  const imgOk = async (u) => {
    try {
      if (!/^https?:\/\//.test(u || '')) return [false, 'not absolute'];
      const published = new URL(u);
      let fetchUrl = published;
      if (LIVE_HOSTS.has(published.hostname)) {
        fetchUrl = new URL(published.pathname + published.search, BASE);
      }
      const r = await request(fetchUrl);
      const where = fetchUrl.href === published.href ? '' : `; fetched ${fetchUrl.href}`;
      return [r.status === 200 && /^image\//.test(r.contentType), `${r.status} ${r.contentType}${where}`];
    } catch (e) {
      return [false, String(e)];
    }
  };
  const [ogi, ogid] = og.image ? await imgOk(og.image) : [false, 'missing'];
  rec('SEO: og:image is absolute and returns an image (200)', ogi, ogid);
  const tc = (await meta('meta[name="twitter:card"]'))[0];
  rec('SEO: twitter:card is summary_large_image', tc === 'summary_large_image', `found ${tc}`);
  const ti = (await meta('meta[name="twitter:image"]'))[0];
  const [tio, tiod] = ti ? await imgOk(ti) : [false, 'missing'];
  rec('SEO: twitter:image returns 200', tio, tiod);
  const lds = await d.$$eval('script[type="application/ld+json"]', els => els.map(e => e.textContent));
  let ld = null, ldErr = '';
  if (lds.length === 1) {
    try { ld = JSON.parse(lds[0]); } catch (e) { ldErr = 'invalid JSON: ' + e.message; }
  } else ldErr = `found ${lds.length} blocks`;
  rec('SEO: exactly one JSON-LD block that parses', !!ld, ldErr);
  if (ld) {
    const cities = (ld.areaServed || []).map(c => typeof c === 'string' ? c : c.name).join(' | ');
    const ok = ld['@type'] === 'Person' && ld.name === 'Farhad Baloch' && ld.telephone === '+1-832-302-1130' && ld.email === 'farhadkbaloch@gmail.com' && ['Columbus', 'Cincinnati', 'Cleveland'].every(c => cities.includes(c));
    rec('SEO: JSON-LD has Person, name, phone, email, 3 cities', ok, `@type=${ld['@type']}, cities=${cities}`);
    const txt = JSON.stringify(ld);
    const banned = ['sameAs', 'aggregateRating', 'review'].filter(k => new RegExp(`"${k}"`).test(txt));
    rec('SEO: JSON-LD has no sameAs/aggregateRating/review (honesty rule)', banned.length === 0, banned.length ? `found ${banned.join(', ')}` : '');
  } else {
    rec('SEO: JSON-LD has Person, name, phone, email, 3 cities', false, 'no JSON-LD');
    rec('SEO: JSON-LD has no sameAs/aggregateRating/review (honesty rule)', false, 'no JSON-LD');
  }
  const rb = await request(new URL('robots.txt', BASE));
  const rbt = rb.status === 200 ? rb.text : '';
  rec('SEO: robots.txt 200, allows all, lists sitemap', rb.status === 200 && /User-agent:\s*\*/i.test(rbt) && !/^Disallow:\s*\/\s*$/mi.test(rbt) && /Sitemap:\s*https:\/\/farhadbaloch\.com\/sitemap\.xml/i.test(rbt), `status ${rb.status}`);
  const sm = await request(new URL('sitemap.xml', BASE));
  const smt = sm.status === 200 ? sm.text : '';
  let smOk = false;
  if (smt) {
    const pg = await browser.newPage();
    smOk = await pg.evaluate(t => {
      const x = new DOMParser().parseFromString(t, 'application/xml');
      return !x.querySelector('parsererror') && [...x.getElementsByTagName('loc')].some(l => l.textContent.trim() === 'https://farhadbaloch.com/');
    }, smt);
    await pg.close();
  }
  rec('SEO: sitemap.xml 200, valid XML, lists https://farhadbaloch.com/', sm.status === 200 && smOk, `status ${sm.status}`);
  const allMeta = (await d.$$eval('meta[content]', els => els.map(e => e.getAttribute('content')))).join(' ') + ' ' + lds.join(' ');
  rec('SEO: no em dash in meta content or JSON-LD', !allMeta.includes('\u2014'));
  {
    const alts = await d.$$eval('img[alt]', (els) => els.map((el) => el.getAttribute('alt') || ''));
    const sources = [
      ['visible text', vis],
      ['title', title],
      ['img alt', alts.join(' ')],
      ['meta/JSON-LD', allMeta],
    ];
    const hits = [];
    for (const [label, text] of sources) {
      for (const match of text.matchAll(/.{0,25}magician.{0,25}/gi)) {
        hits.push(`${label}: "${match[0].replace(/\s+/g, ' ').trim()}"`);
      }
    }
    rec(
      'No "magician" in visible text, alt text, meta tags, or JSON-LD',
      hits.length === 0,
      hits.length
        ? `${hits.slice(0, 3).join('; ')} (remove "magician" from visible copy, alt text, meta tags, and JSON-LD in index.html)`
        : '',
    );
  }
  const MAX_TITLE_LEN = 60;
  const MAX_DESC_LEN = 160;
  const desc = (await meta('meta[name="description"]'))[0] || '';
  const titleOk = title.trim().length > 0 && title.length <= MAX_TITLE_LEN;
  const titleOver = title.length - MAX_TITLE_LEN;
  rec(
    `SEO: title is ${MAX_TITLE_LEN} characters or less`,
    titleOk,
    titleOk
      ? `${title.length}/${MAX_TITLE_LEN} chars`
      : title.trim().length === 0
        ? `empty (limit 1-${MAX_TITLE_LEN}); add a non-empty <title> in index.html`
        : `${title.length} chars (limit ${MAX_TITLE_LEN}); shorten <title> in index.html by at least ${titleOver} ${titleOver === 1 ? 'char' : 'chars'} to ${MAX_TITLE_LEN} or fewer`,
  );
  const descOk = desc.trim().length > 0 && desc.length <= MAX_DESC_LEN;
  const descOver = desc.length - MAX_DESC_LEN;
  rec(
    `SEO: meta description is ${MAX_DESC_LEN} characters or less`,
    descOk,
    descOk
      ? `${desc.length}/${MAX_DESC_LEN} chars`
      : desc.trim().length === 0
        ? `missing or empty (limit 1-${MAX_DESC_LEN}); add a non-empty <meta name="description"> in index.html`
        : `${desc.length} chars (limit ${MAX_DESC_LEN}); shorten <meta name="description"> in index.html by at least ${descOver} ${descOver === 1 ? 'char' : 'chars'} to ${MAX_DESC_LEN} or fewer`,
  );
  await d.locator('#contact').scrollIntoViewIfNeeded();
  await d.screenshot({ path: `${EV}/desktop-contact.png` });
  await d.screenshot({ path: `${EV}/desktop-full.png`, fullPage: true });

  // Mobile
  const m = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  watchRuntimeErrors(m, 'mobile');
  await m.goto(BASE, { waitUntil: 'networkidle' });
  const btn = m.locator('nav a.nav-contact');
  const mobileContactBtn = await checkNavContact(m);
  rec(
    'Mobile red Contact button visible, #9b3535, links to form',
    mobileContactBtn.present && mobileContactBtn.visible && mobileContactBtn.bg === 'rgb(155, 53, 53)' && mobileContactBtn.targetHasForm,
    formatNavContactDetail(mobileContactBtn),
  );
  rec('Mobile logo visible', await m.locator('nav .nav-mark svg').isVisible());
  await m.screenshot({ path: `${EV}/mobile-top.png` });

  {
    const hero = await m.evaluate(() => {
      const mid = (el) => {
        if (!el) return null;
        const range = document.createRange();
        range.selectNodeContents(el);
        const box = range.getBoundingClientRect();
        return (box.left + box.right) / 2;
      };
      const vw = window.innerWidth;
      const buttons = [...document.querySelectorAll('.hero-buttons a')].map((a) => a.getBoundingClientRect());
      const buttonMid = buttons.length
        ? (Math.min(...buttons.map((box) => box.left)) + Math.max(...buttons.map((box) => box.right))) / 2
        : null;
      const heroEl = document.querySelector('.hero');
      const btnRow = document.querySelector('.hero-buttons');
      return {
        vw,
        eyebrow: mid(document.querySelector('.hero-eyebrow')),
        name: mid(document.querySelector('.hero h1')),
        city: mid(document.querySelector('.hero-sub')),
        buttons: buttonMid,
        textAlign: heroEl ? getComputedStyle(heroEl).textAlign : null,
        justify: heroEl ? getComputedStyle(heroEl).justifyContent : null,
        btnJustify: btnRow ? getComputedStyle(btnRow).justifyContent : null,
      };
    });
    const center = hero.vw / 2;
    const near = (x) => x != null && Math.abs(x - center) <= 8;
    rec(
      'Phone hero label, name, city, and buttons are centered',
      near(hero.eyebrow) && near(hero.name) && near(hero.city) && near(hero.buttons) && hero.textAlign === 'center' && hero.justify === 'center' && hero.btnJustify === 'center',
      `vw=${hero.vw}, mid eyebrow/name/city/buttons=${[hero.eyebrow, hero.name, hero.city, hero.buttons].map((n) => n == null ? 'missing' : n.toFixed(1)).join('/')}, text-align=${hero.textAlign}, justify=${hero.justify}, buttons=${hero.btnJustify}`,
    );
  }

  {
    const sizes = await m.evaluate((btnSels) => {
      const labels = [...document.querySelectorAll('.section-label')].map((el) => ({
        t: el.textContent.trim(),
        fs: getComputedStyle(el).fontSize,
      }));
      const buttons = btnSels.flatMap((sel) => [...document.querySelectorAll(sel)].map((el) => ({
        sel,
        fs: getComputedStyle(el).fontSize,
      })));
      return { labels, buttons };
    }, PHONE_BUTTONS);
    rec(
      'Phone section labels are 13px',
      sizes.labels.length > 0 && sizes.labels.every((label) => label.fs === '13px'),
      sizes.labels.map((label) => `${label.t}=${label.fs}`).join(', '),
    );
    rec(
      'Phone buttons are 14px',
      sizes.buttons.length > 0 && sizes.buttons.every((button) => button.fs === '14px'),
      sizes.buttons.map((button) => `${button.sel}=${button.fs}`).join(', '),
    );
  }

  {
    const rows = await alignmentReport(m, 'left');
    const failed = rows.filter((row) => !row.ok);
    rec(
      'Phone intro, performances, video, and newsletter text is left-aligned',
      rows.every((row) => row.ok),
      failed.length ? failed.map((row) => `${row.sel} (${row.detail})`).join('; ') : `${rows.length} selectors`,
    );
  }

  {
    const layout = await m.evaluate(() => {
      const footer = document.querySelector('footer');
      const form = document.querySelector('.newsletter-form');
      const sub = form && form.querySelector('button');
      const formBox = form && form.getBoundingClientRect();
      const buttonBox = sub && sub.getBoundingClientRect();
      return {
        footerAlign: footer ? getComputedStyle(footer).textAlign : null,
        formW: formBox ? formBox.width : null,
        btnW: buttonBox ? buttonBox.width : null,
      };
    });
    rec(
      'Phone Subscribe button is full width',
      layout.formW != null && layout.btnW != null && Math.abs(layout.btnW - layout.formW) <= 1,
      `button=${layout.btnW} form=${layout.formW}`,
    );
    rec('Phone footer stays centered', layout.footerAlign === 'center', `text-align=${layout.footerAlign}`);
  }

  if (mobileContactBtn.present && mobileContactBtn.visible) {
    await btn.click();
    await m.waitForTimeout(1200);
    const formTop = await m.$eval('#contact', e => e.getBoundingClientRect().top);
    rec('Mobile Contact tap scrolls to contact section', Math.abs(formTop) < 200, `contact top=${Math.round(formTop)}`);
  } else {
    rec('Mobile Contact tap scrolls to contact section', false, 'nav a.nav-contact missing or hidden');
  }
  await m.screenshot({ path: `${EV}/mobile-after-contact-tap.png` });
  await m.screenshot({ path: `${EV}/mobile-full.png`, fullPage: true });

  {
    const problems = [];
    const floorFor = (frac) => (frac === 0 ? 0.98 : 0.85);
    const note = (label, row) => {
      const bits = [];
      if (row.frac <= 0.3 && (!row.nameOn || !row.bookOn)) {
        bits.push(`${label} @${row.frac}: name or Book a show has left the screen`);
      }
      if ((row.nameOn || row.frac <= 0.3) && row.name < floorFor(row.frac)) {
        bits.push(`${label} @${row.frac}: name ${row.name.toFixed(2)}`);
      }
      if ((row.bookOn || row.frac <= 0.3) && row.book < floorFor(row.frac)) {
        bits.push(`${label} @${row.frac}: Book a show ${row.book.toFixed(2)}`);
      }
      return bits;
    };
    for (const vp of HERO_SCREENS) {
      const page = await browser.newPage({ viewport: vp });
      watchRuntimeErrors(page, `hero-${vp.width}x${vp.height}`);
      await page.goto(BASE, { waitUntil: 'networkidle' });
      const rows = await heroStrength(page);
      rows.forEach((row) => problems.push(...note(`${vp.width}x${vp.height}`, row)));
      await page.close();
    }
    const quiet = await browser.newPage({
      viewport: { width: 375, height: 812 },
      reducedMotion: 'reduce',
    });
    watchRuntimeErrors(quiet, 'hero-reduced-motion');
    await quiet.goto(BASE, { waitUntil: 'networkidle' });
    const quietRows = await heroStrength(quiet);
    const canvasHidden = await quiet.evaluate(() => getComputedStyle(document.querySelector('.mg-field')).display === 'none');
    if (!canvasHidden) problems.push('reduced motion still shows the star canvas');
    quietRows.forEach((row) => {
      if (row.name < 0.98 || row.book < 0.98) {
        problems.push(`reduced motion @${row.frac}: name ${row.name.toFixed(2)}, Book a show ${row.book.toFixed(2)}`);
      }
    });
    await quiet.close();
    rec(
      'Hero name and Book a show stay readable while they are on screen',
      problems.length === 0,
      problems.join('; ') || '375, 414, and 1440 at the top, 30%, and 60% of the hero',
    );
  }

  {
    const starIssues = [];
    const summaries = [];
    for (const vp of HERO_SCREENS.filter((s) => s.width <= 900)) {
      const page = await browser.newPage({ viewport: vp });
      watchRuntimeErrors(page, `stars-${vp.width}x${vp.height}`);
      await page.addInitScript(() => {
        const parseAlpha = (style) => {
          const match = String(style).match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
          return match ? parseFloat(match[1]) : 1;
        };
        window.__mgStats = {
          firstDrawAt: null,
          lastDrawAt: null,
          frames: 0,
          strokes: 0,
          fills: 0,
          maxFillAlpha: 0,
        };
        const origClear = CanvasRenderingContext2D.prototype.clearRect;
        const origStroke = CanvasRenderingContext2D.prototype.stroke;
        const origFill = CanvasRenderingContext2D.prototype.fill;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
          if (this.canvas && this.canvas.classList.contains('mg-field')) {
            const now = performance.now();
            if (window.__mgStats.firstDrawAt === null) window.__mgStats.firstDrawAt = now;
            window.__mgStats.lastDrawAt = now;
            window.__mgStats.frames += 1;
            window.__mgStats.strokes = 0;
            window.__mgStats.fills = 0;
            window.__mgStats.maxFillAlpha = 0;
          }
          return origClear.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.stroke = function (...args) {
          if (this.canvas && this.canvas.classList.contains('mg-field')) {
            window.__mgStats.strokes += 1;
          }
          return origStroke.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.fill = function (...args) {
          if (this.canvas && this.canvas.classList.contains('mg-field')) {
            window.__mgStats.fills += 1;
            window.__mgStats.maxFillAlpha = Math.max(window.__mgStats.maxFillAlpha, parseAlpha(this.fillStyle));
          }
          return origFill.apply(this, args);
        };
      });
      await page.goto(BASE, { waitUntil: 'networkidle' });
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const ready = await page.evaluate(() => {
          const s = window.__mgStats;
          return s && s.firstDrawAt !== null && s.lastDrawAt !== null && (s.lastDrawAt - s.firstDrawAt) >= 1900;
        });
        if (ready) break;
        await page.waitForTimeout(100);
      }
      const info = await page.evaluate(() => {
        const canvas = document.querySelector('.mg-field');
        if (!canvas) return null;
        const style = getComputedStyle(canvas);
        const ctx = canvas.getContext('2d');
        let nonZeroPixels = 0;
        if (ctx && canvas.width > 0 && canvas.height > 0) {
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] > 0) nonZeroPixels += 1;
          }
        }
        return {
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          width: canvas.width,
          height: canvas.height,
          nonZeroPixels,
          stats: window.__mgStats,
        };
      });
      const tag = `${vp.width}x${vp.height}`;
      if (!info) {
        starIssues.push(`${tag}: missing .mg-field canvas in index.html`);
      } else {
        const vpIssues = [];
        if (info.display === 'none' || info.visibility === 'hidden') {
          vpIssues.push(`hidden (display=${info.display}, visibility=${info.visibility})`);
        }
        if (parseFloat(info.opacity) !== 1) {
          vpIssues.push(`opacity=${info.opacity} (expected 1; keep .mg-field at full opacity on small screens in index.html)`);
        }
        if (info.width < 300 || info.height < 600) {
          vpIssues.push(`canvas ${info.width}x${info.height} too small`);
        }
        if (info.nonZeroPixels <= 100) {
          vpIssues.push(`only ${info.nonZeroPixels} painted pixels`);
        }
        if (info.stats.fills < 16) {
          vpIssues.push(`only ${info.stats.fills} stars drawn (expected >=16)`);
        }
        if (info.stats.strokes < 1) {
          vpIssues.push('0 constellation lines drawn');
        }
        if (info.stats.maxFillAlpha <= 0.5) {
          vpIssues.push(`max star alpha ${info.stats.maxFillAlpha.toFixed(2)} <= 0.5 (paint small-screen stars at desktop strength in index.html)`);
        }
        if (vpIssues.length) {
          starIssues.push(`${tag}: ${vpIssues.join(', ')}`);
        } else {
          summaries.push(`${tag}: opacity=1, ${info.stats.fills} stars, ${info.stats.strokes} lines, ${info.nonZeroPixels}px`);
        }
      }
      await page.close();
    }
    rec(
      'Small-screen hero stars render at full opacity (375px and 414px)',
      starIssues.length === 0,
      starIssues.length ? starIssues.join('; ') : summaries.join('; '),
    );
  }

  rec(
    'No uncaught pageerror or console.error during verification',
    runtimeErrors.length === 0,
    runtimeErrors.length
      ? formatRuntimeErrors(runtimeErrors)
      : `0 errors across ${watchedPages} page loads`,
  );
} catch (e) {
  rec('Script error', false, String(e));
} finally {
  if (browser) await browser.close().catch(() => {});
}

fs.writeFileSync(`${EV}/results.json`, JSON.stringify({ site: BASE, at: new Date().toString(), results }, null, 2));
const fails = results.filter(r => !r.pass).length;
console.log(`\n${results.length - fails}/${results.length} passed`);
if (results.filter(r => r.name !== 'Script error').length !== EXPECTED_CHECKS) {
  console.error(`Expected ${EXPECTED_CHECKS} checks, recorded ${results.filter(r => r.name !== 'Script error').length}.`);
  process.exit(1);
}
process.exit(fails ? 1 : 0);
