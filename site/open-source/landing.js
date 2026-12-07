// The static page already contains the first article and links to every workflow.
(function () {
  'use strict';

  const demo = document.getElementById('demo');
  if (!demo) return;

  const rail = demo.querySelector('.rail');
  const controls = demo.querySelector('.controls');
  const title = demo.querySelector('#demo-title');
  const caption = demo.querySelector('#demo-caption');
  const counter = demo.querySelector('.counter');
  const previous = demo.querySelector('#prev');
  const next = demo.querySelector('#next');
  if (!rail || !controls || !title || !caption || !counter || !previous || !next) return;

  const tabs = Array.from(rail.querySelectorAll('a[data-panel]'));
  const panels = tabs.map(tab => document.getElementById(tab.dataset.panel));
  if (!tabs.length || panels.some(panel => !panel || !demo.contains(panel))) return;

  const sections = demo.querySelectorAll('.source-row[data-section]');
  const firstCaption = caption.textContent;
  let current = 0;

  function selectStep(index) {
    if (index < 0 || index >= tabs.length) return;
    current = index;
    panels.forEach((panel, position) => {
      const selected = position === index;
      panel.hidden = !selected;
      tabs[position].setAttribute('aria-selected', String(selected));
      tabs[position].tabIndex = selected ? 0 : -1;
    });
    const tab = tabs[index];
    title.textContent = tab.dataset.title;
    caption.textContent = tab.dataset.caption || firstCaption;
    counter.textContent = (index + 1) + ' / ' + tabs.length;
    sections.forEach(row => {
      row.classList.toggle('active', row.dataset.section === panels[index].dataset.section);
    });
  }

  function advance(delta) {
    selectStep((current + delta + tabs.length) % tabs.length);
  }

  rail.setAttribute('role', 'tablist');
  tabs.forEach((tab, index) => {
    const panel = panels[index];
    tab.id = 'tab-' + panel.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    tab.parentElement.setAttribute('role', 'presentation');
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;

    tab.addEventListener('click', event => {
      event.preventDefault();
      selectStep(index);
    });
    tab.addEventListener('keydown', event => {
      switch (event.key) {
        case 'ArrowLeft': advance(-1); break;
        case 'ArrowRight': advance(1); break;
        case 'Home': selectStep(0); break;
        case 'End': selectStep(tabs.length - 1); break;
        case ' ': selectStep(index); break;
        default: return;
      }
      event.preventDefault();
      tabs[current].focus();
    });
  });
  previous.addEventListener('click', () => advance(-1));
  next.addEventListener('click', () => advance(1));

  document.querySelectorAll('a[data-demo]').forEach(link => {
    const index = panels.findIndex(panel => panel.id === link.dataset.demo);
    if (index < 0) return;
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      selectStep(index);
      tabs[index].focus({ preventScroll: true });
      demo.scrollIntoView({ block: 'start' });
    });
  });

  const library = demo.querySelector('.library');
  if (library) {
    const list = library.querySelector('.article-list');
    const articles = Array.from(library.querySelectorAll('.read article'));
    const browse = library.querySelector('.mobile-back');
    const returnToBrief = library.querySelector('#return-to-brief');
    const libraryIndex = panels.indexOf(library.closest('.panel'));
    const editionIndex = panels.findIndex(panel => panel.id === 'panel-edition');
    let lastCitation = null;

    function openArticle(id, citation) {
      const article = articles.find(item => item.id === 'article-' + id);
      if (!article || libraryIndex < 0) return;
      selectStep(libraryIndex);
      library.classList.remove('browsing');
      articles.forEach(item => { item.hidden = item !== article; });
      library.querySelectorAll('[data-article]').forEach(item => {
        const selected = item.dataset.article === id;
        item.classList.toggle('current', selected);
        item.setAttribute('aria-pressed', String(selected));
      });
      lastCitation = citation;
      if (returnToBrief) returnToBrief.hidden = !citation;
      const heading = article.querySelector('h3');
      if (heading) heading.focus();
    }

    if (list) {
      list.querySelectorAll('[data-article]').forEach(item => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = item.className;
        button.dataset.article = item.dataset.article;
        button.setAttribute('aria-pressed', String(item.classList.contains('current')));
        while (item.firstChild) button.appendChild(item.firstChild);
        item.replaceWith(button);
        button.addEventListener('click', () => openArticle(button.dataset.article, null));
      });
    }
    if (browse && list) {
      browse.hidden = false;
      browse.addEventListener('click', () => {
        library.classList.add('browsing');
        const selected = list.querySelector('.current');
        if (selected) selected.focus();
      });
    }
    demo.querySelectorAll('[data-cite]').forEach(button => {
      button.addEventListener('click', () => openArticle(button.dataset.cite, button));
    });
    if (returnToBrief && editionIndex >= 0) {
      returnToBrief.addEventListener('click', () => {
        selectStep(editionIndex);
        if (lastCitation) lastCitation.focus();
        returnToBrief.hidden = true;
      });
    }
  }

  const weekday = demo.querySelector('#weekday');
  const schedule = demo.querySelector('#schedule-preview');
  if (weekday && schedule) {
    weekday.addEventListener('change', () => {
      schedule.textContent = 'Delivery every ' + weekday.value + ' at 08:00 in your local time.';
    });
  }
  const delivery = demo.querySelector('#delivery-grant');
  const grant = demo.querySelector('#grant-preview');
  if (delivery && grant) {
    delivery.addEventListener('change', () => {
      grant.textContent = delivery.checked
        ? 'This client can read the library and deliver reports to an existing channel.'
        : 'This client can read the library.';
    });
  }

  selectStep(0);
  controls.hidden = false;
  demo.classList.add('enhanced');
})();

(function () {
  'use strict';

  const openBtn = document.getElementById('enterprise-open');
  const dialog = document.getElementById('enterprise-dialog');
  const closeBtn = document.getElementById('enterprise-close');
  const form = document.getElementById('enterprise-form');
  const errorEl = document.getElementById('ei-error');
  const submitBtn = document.getElementById('ei-submit');
  const successEl = document.getElementById('enterprise-success');
  const doneBtn = document.getElementById('enterprise-done');
  if (!openBtn || !dialog || !closeBtn || !form || !errorEl || !submitBtn || !successEl || !doneBtn) return;
  if (typeof dialog.showModal !== 'function') return;

  const nameInput = form.elements.namedItem('name');
  const emailInput = form.elements.namedItem('email');
  const companyInput = form.elements.namedItem('company');
  const messageInput = form.elements.namedItem('message');
  const websiteInput = form.elements.namedItem('website');
  const submitLabel = submitBtn.textContent;
  let openedAt = 0;

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function clearError() {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }

  openBtn.hidden = false;

  openBtn.addEventListener('click', () => {
    clearError();
    form.hidden = false;
    successEl.hidden = true;
    submitBtn.disabled = false;
    submitBtn.textContent = submitLabel;
    openedAt = Date.now();
    dialog.showModal();
    if (nameInput) nameInput.focus();
  });

  closeBtn.addEventListener('click', () => dialog.close());
  doneBtn.addEventListener('click', () => dialog.close());

  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });

  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      dialog.querySelectorAll('button:not([disabled]):not([hidden]), input:not([disabled]):not([tabindex="-1"]), textarea:not([disabled])')
    ).filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  dialog.addEventListener('close', () => {
    openBtn.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearError();

    const name = nameInput ? nameInput.value.trim() : '';
    const email = emailInput ? emailInput.value.trim() : '';
    const company = companyInput ? companyInput.value.trim() : '';
    const message = messageInput ? messageInput.value.trim() : '';
    const website = websiteInput ? websiteInput.value : '';

    if (!name) {
      showError('Please enter your name.');
      if (nameInput) nameInput.focus();
      return;
    }
    if (!email || (emailInput && !emailInput.checkValidity())) {
      showError('Please enter a valid work email address.');
      if (emailInput) emailInput.focus();
      return;
    }
    if (!company) {
      showError('Please enter your company.');
      if (companyInput) companyInput.focus();
      return;
    }
    if (!message) {
      showError('Please describe your use case.');
      if (messageInput) messageInput.focus();
      return;
    }

    const endpoint = form.dataset.endpoint;
    if (!endpoint) {
      showError('This form is not available right now.');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ name, email, company, message, website, openedAt }),
      });
      if (response.ok) {
        form.reset();
        form.hidden = true;
        successEl.hidden = false;
        doneBtn.focus();
        return;
      }
      let messageText = 'Could not send your message right now. Please try again later.';
      try {
        const data = await response.json();
        if (data && typeof data.error === 'string' && data.error.trim()) {
          messageText = data.error;
        }
      } catch {
        // Keep the generic error message when the response body is not JSON.
      }
      showError(messageText);
    } catch {
      showError('Could not reach the server. Please check your connection and try again.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
    }
  });
})();
