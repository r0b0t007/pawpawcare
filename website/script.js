document.documentElement.classList.add('js');

// The few words this script writes, in the page's language (<html lang>).
var TEXT = {
  en: { openMenu: 'Open menu', closeMenu: 'Close menu', joining: 'Joining…' },
  fr: { openMenu: 'Ouvrir le menu', closeMenu: 'Fermer le menu', joining: 'Inscription…' },
  es: { openMenu: 'Abrir el menú', closeMenu: 'Cerrar el menú', joining: 'Enviando…' },
}[(document.documentElement.lang || 'en').slice(0, 2)] || null;
if (!TEXT) TEXT = { openMenu: 'Open menu', closeMenu: 'Close menu', joining: 'Joining…' };

// Sticky header shadow once the page scrolls
var header = document.getElementById('site-header');
if (header) {
  var onScroll = function () {
    header.classList.toggle('scrolled', window.scrollY > 8);
  };
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

// Mobile nav toggle
var navToggle = document.querySelector('.nav-toggle');
if (navToggle && header) {
  var primaryNav = document.getElementById('primary-nav');
  var headerLang = header.querySelector('.header-actions .lang-switch');
  if (primaryNav && headerLang && !primaryNav.querySelector('.lang-switch-drawer')) {
    // Copy language links into a group inside the mobile drawer so narrow-screen
    // visitors can switch languages without scrolling to the footer (no nested <nav>).
    var drawerLang = document.createElement('div');
    drawerLang.className = 'lang-switch lang-switch-drawer';
    drawerLang.setAttribute('role', 'group');
    var langLabel = headerLang.getAttribute('aria-label');
    if (langLabel) drawerLang.setAttribute('aria-label', langLabel);
    headerLang.querySelectorAll('a').forEach(function (link) {
      drawerLang.appendChild(link.cloneNode(true));
    });
    primaryNav.appendChild(drawerLang);
  }
  var togglePath = navToggle.querySelector('svg path');
  var ICON_OPEN = 'M6 6l12 12M18 6l-12 12';
  var ICON_CLOSED = 'M3 6h18M3 12h18M3 18h18';
  var setNav = function (open) {
    header.classList.toggle('nav-open', open);
    navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    navToggle.setAttribute('aria-label', open ? TEXT.closeMenu : TEXT.openMenu);
    if (togglePath) togglePath.setAttribute('d', open ? ICON_OPEN : ICON_CLOSED);
  };
  navToggle.addEventListener('click', function () {
    setNav(!header.classList.contains('nav-open'));
  });
  // Close when a link is tapped, on Escape, or when tapping outside the header
  header.querySelectorAll('#primary-nav a').forEach(function (a) {
    a.addEventListener('click', function () { setNav(false); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setNav(false);
  });
  document.addEventListener('click', function (e) {
    if (header.classList.contains('nav-open') && !header.contains(e.target)) setNav(false);
  });
}

// Reveal sections as they enter the viewport (CSS no-ops under reduced motion)
if ('IntersectionObserver' in window) {
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) {
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      }
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('.reveal').forEach(function (el) { io.observe(el); });
  // Safety net: if the observer never fires (bfcache restore, anchor jumps, odd
  // viewports) nothing should stay invisible.
  setTimeout(function () {
    document.querySelectorAll('.reveal:not(.in)').forEach(function (el) { el.classList.add('in'); });
  }, 1500);
} else {
  document.querySelectorAll('.reveal').forEach(function (el) { el.classList.add('in'); });
}

// Prevent double submits; button shows progress while the POST is in flight
document.querySelectorAll('form[name="waitlist"]').forEach(function (form) {
  var btn = form.querySelector('button[type="submit"]');
  if (btn && !btn.dataset.originalText) {
    btn.dataset.originalText = btn.textContent;
  }
  form.addEventListener('submit', function () {
    var submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) {
      if (!submitBtn.dataset.originalText) {
        submitBtn.dataset.originalText = submitBtn.textContent;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = TEXT.joining;
    }
  });
});

// Restore waitlist submit buttons if the page is restored from bfcache (Back navigation)
window.addEventListener('pageshow', function () {
  document.querySelectorAll('form[name="waitlist"] button[type="submit"]').forEach(function (btn) {
    if (btn.disabled) {
      btn.disabled = false;
      if (btn.dataset.originalText) {
        btn.textContent = btn.dataset.originalText;
      }
    }
  });
});

// Interactive hero care-scenario switcher (accessible WAI-ARIA tablist with
// roving tabindex, arrow-key navigation, preloaded image decode, and
// progressive-enhancement View Transitions on the whole phone frame so the
// Dynamic Island and sticky header stay intact).
var heroSwitcher = document.querySelector('[data-hero-switcher]');
var heroPhoneImg = document.getElementById('hero-phone-img');
if (heroSwitcher && heroPhoneImg) {
  var heroPhonePanel = document.getElementById('hero-phone-panel');
  var heroTabs = Array.prototype.slice.call(heroSwitcher.querySelectorAll('[role="tab"]'));
  var preloadCache = {};
  var switchSeq = 0;
  var activeTransition = null;

  var preloadTab = function (tab) {
    if (!tab) return null;
    var src = tab.getAttribute('data-hero-src');
    var srcset = tab.getAttribute('data-hero-srcset');
    var key = srcset || src;
    if (!key || preloadCache[key] || typeof Image !== 'function') return preloadCache[key] || null;
    var loader = new Image();
    var sizes = heroPhoneImg.getAttribute('sizes');
    if (sizes && srcset) loader.sizes = sizes;
    if (srcset) loader.srcset = srcset;
    if (src) loader.src = src;
    var p = typeof loader.decode === 'function'
      ? loader.decode().catch(function () {})
      : new Promise(function (resolve) {
          if (loader.complete) { resolve(); return; }
          loader.onload = resolve;
          loader.onerror = resolve;
        });
    preloadCache[key] = p;
    return p;
  };

  var applyHeroImage = function (tab) {
    var src = tab.getAttribute('data-hero-src');
    var srcset = tab.getAttribute('data-hero-srcset');
    var alt = tab.getAttribute('data-hero-alt');
    if (src) heroPhoneImg.setAttribute('src', src);
    if (srcset) heroPhoneImg.setAttribute('srcset', srcset);
    else heroPhoneImg.removeAttribute('srcset');
    if (alt) heroPhoneImg.setAttribute('alt', alt);
  };

  var commitHeroImage = function (tab, seq) {
    if (seq !== switchSeq) return;
    if (typeof document.startViewTransition === 'function') {
      var target = heroPhonePanel || heroPhoneImg;
      target.style.viewTransitionName = 'hero-phone';
      if (header) header.style.viewTransitionName = 'site-header';
      var vt = document.startViewTransition(function () {
        if (seq !== switchSeq) return;
        applyHeroImage(tab);
      });
      activeTransition = vt;
      // Swallow AbortError on vt.ready if a rapid subsequent tap skips this transition.
      if (vt && vt.ready && typeof vt.ready.catch === 'function') {
        vt.ready.catch(function () {});
      }
      var cleanup = function () {
        if (activeTransition !== vt) return;
        activeTransition = null;
        target.style.viewTransitionName = '';
        if (header) header.style.viewTransitionName = '';
      };
      if (vt && vt.finished && typeof vt.finished.finally === 'function') {
        vt.finished.finally(cleanup);
      } else {
        cleanup();
      }
    } else {
      applyHeroImage(tab);
    }
  };

  var selectHeroTab = function (tab) {
    if (!tab || tab.getAttribute('aria-selected') === 'true') return;
    switchSeq += 1;
    var seq = switchSeq;

    // Update ARIA and roving tabindex synchronously so rapid arrow-key presses
    // never race against an asynchronous View Transition callback.
    heroTabs.forEach(function (btn) {
      var active = btn === tab;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.setAttribute('tabindex', active ? '0' : '-1');
    });
    if (heroPhonePanel && tab.getAttribute('id')) {
      heroPhonePanel.setAttribute('aria-labelledby', tab.getAttribute('id'));
    }
    if (typeof tab.scrollIntoView === 'function') {
      try {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch (_) {}
    }

    var ready = preloadTab(tab);
    if (ready && typeof ready.then === 'function' && typeof document.startViewTransition === 'function') {
      var settled = false;
      var go = function () {
        if (settled) return;
        settled = true;
        commitHeroImage(tab, seq);
      };
      var timer = setTimeout(go, 180);
      ready.then(function () {
        clearTimeout(timer);
        go();
      });
    } else {
      commitHeroImage(tab, seq);
    }
  };

  heroTabs.forEach(function (tab, index) {
    var warm = function () {
      if (tab.getAttribute('aria-selected') === 'true') return;
      preloadTab(tab);
    };
    tab.addEventListener('pointerenter', warm);
    tab.addEventListener('focusin', warm);
    tab.addEventListener('click', function () {
      selectHeroTab(tab);
    });
    tab.addEventListener('keydown', function (e) {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      var next = null;
      if (e.key === 'ArrowRight') next = heroTabs[(index + 1) % heroTabs.length];
      else if (e.key === 'ArrowLeft') next = heroTabs[(index - 1 + heroTabs.length) % heroTabs.length];
      else if (e.key === 'Home') next = heroTabs[0];
      else if (e.key === 'End') next = heroTabs[heroTabs.length - 1];
      if (!next) return;
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof next.focus === 'function') next.focus();
      selectHeroTab(next);
    });
  });
}
