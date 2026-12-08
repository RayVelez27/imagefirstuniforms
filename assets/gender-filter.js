/**
 * Gender filter for collection pages (theme-side; products are not tagged).
 *
 * Each product is classified from its title:
 *   - "Women's" / "Womens" / "Women"  -> women
 *   - "Men's" / "Mens" / "Men"        -> men
 *   - "Unisex", both of the above, or neither -> unisex
 *
 * The Gender group is rendered last in the filter widget by snippets/facet-filters.liquid
 * (inputs named "gender"). The selection lives in the URL (?gender=women&gender=unisex):
 * Shopify ignores that parameter, and the theme keeps it when other filters or the sort change.
 *
 * Because Shopify paginates the grid, filtering one page would miss products. When a gender
 * is selected, every page of the current (Shopify-filtered, sorted) collection view is loaded
 * through the section rendering API, filtered here, and shown as one list without pagination.
 * The same full list gives the counts next to each option.
 */
(function () {
  'use strict';

  var GENDERS = ['men', 'women', 'unisex'];
  var MAX_PAGES = 40; // safety cap: 40 pages x up to 50 products
  var WOMEN_RE = /\bwomen(?:['’]?s)?\b/i;
  var MEN_RE = /\bmen(?:['’]?s)?\b/i; // \b keeps "women" from matching
  var UNISEX_RE = /\bunisex\b/i;

  var cache = {}; // collection view key -> Promise<Array<Element>>
  var applying = false;
  var pendingApply = false;

  function classify(title) {
    title = title || '';
    if (UNISEX_RE.test(title)) return 'unisex';
    var women = WOMEN_RE.test(title);
    var men = MEN_RE.test(title);
    if (women && !men) return 'women';
    if (men && !women) return 'men';
    return 'unisex';
  }

  function itemGender(item) {
    return classify(item.getAttribute('data-product-title'));
  }

  function getFacet() {
    return document.querySelector('product-facet');
  }

  function selectedGenders() {
    var params = new URLSearchParams(window.location.search);
    return params.getAll('gender').map(function (g) { return g.toLowerCase(); })
      .filter(function (g, i, all) { return GENDERS.indexOf(g) !== -1 && all.indexOf(g) === i; });
  }

  // URL of the current collection view without gender/page, used as the cache key and to fetch pages.
  function viewUrl() {
    var url = new URL(window.location.href);
    url.searchParams.delete('gender');
    url.searchParams.delete('page');
    url.searchParams.delete('section_id');
    url.hash = '';
    return url;
  }

  function fetchAllItems(facet, pages) {
    var base = viewUrl();
    var key = base.toString();
    if (cache[key]) return cache[key];

    var sectionId = facet.getAttribute('section-id');
    var total = Math.min(Math.max(pages, 1), MAX_PAGES);
    var requests = [];
    for (var p = 1; p <= total; p++) {
      var url = new URL(base.toString());
      url.searchParams.set('page', String(p));
      url.searchParams.set('section_id', sectionId);
      requests.push(
        fetch(url.toString(), { credentials: 'same-origin' })
          .then(function (res) { return res.text(); })
          .then(function (html) {
            var div = document.createElement('div');
            div.innerHTML = html;
            return Array.prototype.slice.call(div.querySelectorAll('.product-list__inner > product-item'));
          })
      );
    }

    cache[key] = Promise.all(requests)
      .then(function (pagesOfItems) { return [].concat.apply([], pagesOfItems); })
      .catch(function (err) {
        delete cache[key];
        throw err;
      });
    return cache[key];
  }

  function syncCheckboxes(selected) {
    var inputs = document.querySelectorAll('[data-gender-filter] input[name="gender"]');
    Array.prototype.forEach.call(inputs, function (input) {
      input.checked = selected.indexOf(input.value) !== -1;
    });
    // Keep the group open while something is selected.
    if (selected.length) {
      var toggle = document.querySelector('[data-gender-filter] .collapsible-toggle');
      var content = document.getElementById('facet-filter-gender');
      if (toggle && content && toggle.getAttribute('aria-expanded') !== 'true') {
        toggle.setAttribute('aria-expanded', 'true');
        content.setAttribute('open', '');
        content.style.overflow = 'visible';
      }
    }
  }

  function setCounts(items) {
    var counts = { men: 0, women: 0, unisex: 0 };
    items.forEach(function (item) { counts[itemGender(item)]++; });
    GENDERS.forEach(function (g) {
      var el = document.querySelector('[data-gender-count="' + g + '"]');
      if (el) el.textContent = '(' + counts[g] + ')';
    });
  }

  function renderFiltered(facet, items, selected) {
    var list = facet.querySelector('.product-list__inner');
    if (!list) return;
    var matches = items.filter(function (item) { return selected.indexOf(itemGender(item)) !== -1; });

    var fragment = document.createDocumentFragment();
    matches.forEach(function (item) {
      var clone = item.cloneNode(true);
      clone.removeAttribute('reveal'); // no stagger animation: show immediately
      fragment.appendChild(clone);
    });
    list.innerHTML = '';
    list.appendChild(fragment);

    var empty = facet.querySelector('[data-gender-empty]');
    if (!matches.length) {
      if (!empty) {
        empty = document.createElement('p');
        empty.setAttribute('data-gender-empty', '');
        empty.className = 'text--subdued';
        empty.style.padding = '24px 0';
        empty.textContent = 'No products match the selected gender.';
        list.parentNode.insertBefore(empty, list.nextSibling);
      }
    } else if (empty) {
      empty.remove();
    }

    var pagination = facet.querySelector('page-pagination');
    if (pagination) pagination.style.display = 'none';

    var count = facet.querySelector('.product-facet__meta-bar-item--count');
    if (count) count.textContent = matches.length + (matches.length === 1 ? ' product' : ' products');

    var productList = list.closest('product-list');
    if (productList) productList.setAttribute('data-gender-applied', '');
  }

  function setLoading(facet, loading) {
    var list = facet.querySelector('.product-list__inner');
    if (list) {
      list.style.transition = 'opacity .2s';
      list.style.opacity = loading ? '0.35' : '';
    }
  }

  function apply() {
    if (applying) { pendingApply = true; return; }
    var facet = getFacet();
    if (!facet || !document.querySelector('[data-gender-filter]')) return;

    var selected = selectedGenders();
    syncCheckboxes(selected);

    var productList = facet.querySelector('product-list');
    if (!productList) return;
    var pages = parseInt(productList.getAttribute('data-pages'), 10) || 1;
    var alreadyFiltered = productList.hasAttribute('data-gender-applied');

    if (!selected.length) {
      if (alreadyFiltered) {
        // Put back Shopify's normal, paginated grid for the current filters.
        productList.dispatchEvent(new CustomEvent('facet:criteria-changed', {
          bubbles: true,
          detail: { url: window.location.pathname + window.location.search }
        }));
        return;
      }
      // Counts only. A single page is already all here; for multi-page collections the
      // rest is loaded when the Gender group is opened (see onGenderToggle), not on every visit.
      if (pages <= 1) {
        setCounts(Array.prototype.slice.call(productList.querySelectorAll('.product-list__inner > product-item')));
      } else if (cache[viewUrl().toString()]) {
        cache[viewUrl().toString()].then(setCounts).catch(function () {});
      }
      return;
    }

    applying = true;
    setLoading(facet, true);
    fetchAllItems(facet, pages)
      .then(function (items) {
        // The selection or view may have changed while loading; render the latest.
        if (pendingApply) return;
        setCounts(items);
        renderFiltered(facet, items, selectedGenders());
      })
      .catch(function (err) {
        console.error('Gender filter: could not load products', err);
      })
      .then(function () {
        applying = false;
        setLoading(facet, false);
        if (pendingApply) { pendingApply = false; apply(); }
      });
  }

  function onGenderChange(event) {
    var input = event.target;
    if (!input || input.name !== 'gender' || !input.closest('[data-gender-filter]')) return;
    var url = new URL(window.location.href);
    url.searchParams.delete('gender');
    url.searchParams.delete('page');
    var inputs = document.querySelectorAll('[data-gender-filter] input[name="gender"]');
    Array.prototype.forEach.call(inputs, function (i) {
      if (i.checked) url.searchParams.append('gender', i.value);
    });
    history.replaceState({}, '', url.toString());
    apply();
  }

  function onGenderToggle(event) {
    var toggle = event.target.closest && event.target.closest('[data-gender-filter] .collapsible-toggle');
    if (!toggle) return;
    var facet = getFacet();
    var productList = facet && facet.querySelector('product-list');
    if (!productList) return;
    var pages = parseInt(productList.getAttribute('data-pages'), 10) || 1;
    if (pages > 1) fetchAllItems(facet, pages).then(setCounts).catch(function () {});
  }

  function init() {
    var facet = getFacet();
    if (!facet) return;

    document.addEventListener('change', onGenderChange);
    document.addEventListener('click', onGenderToggle);

    // Shopify filter/sort changes re-render #facet-main and #facet-filters: re-apply after.
    var timer = null;
    var observer = new MutationObserver(function (mutations) {
      var rerendered = mutations.some(function (m) {
        return m.target.id === 'facet-main' || m.target.id === 'facet-filters';
      });
      if (!rerendered) return;
      clearTimeout(timer);
      timer = setTimeout(apply, 50);
    });
    var main = facet.querySelector('#facet-main');
    var filters = document.getElementById('facet-filters');
    if (main) observer.observe(main, { childList: true });
    if (filters) observer.observe(filters, { childList: true });

    apply();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
