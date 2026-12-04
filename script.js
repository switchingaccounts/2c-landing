(() => {
  const EMAIL = 'info@2c.net.ua';
  const MAP_URL = 'https://www.openstreetmap.org/export/embed.html?bbox=30.7069%2C46.3947%2C30.71436%2C46.3993&layer=mapnik&marker=46.39700%2C30.71063';

  const form = document.querySelector('.repair-form');
  const fields = form.elements;
  const status = form.querySelector('.form-status');
  const draftTools = form.querySelector('.draft-tools');
  const draftFallback = form.querySelector('.draft-fallback');
  let draft = '';
  let checked = false;

  function say(message, error = false) {
    status.toggleAttribute('data-error', error);
    status.textContent = message;
  }

  function validate() {
    const value = key => fields[key].value.trim();
    const phone = value('phone');
    const email = value('email');
    const digits = phone.replace(/\D/g, '').length;

    let phoneError = '';
    if (phone && (digits < 7 || digits > 15 || !/^\+?[\d\s().-]+$/.test(phone))) {
      phoneError = 'Перевірте номер телефону.';
    } else if (!phone && !email) {
      phoneError = 'Вкажіть телефон або електронну пошту.';
    }

    const errors = {
      name: value('name') ? '' : 'Вкажіть ім’я.',
      phone: phoneError,
      email: email && fields.email.validity.typeMismatch ? 'Перевірте адресу електронної пошти.' : '',
      device: value('device') ? '' : 'Оберіть тип техніки.',
      problem: value('problem') ? '' : 'Опишіть несправність.',
      consent: fields.consent.checked ? '' : 'Підтвердьте згоду на обробку даних.',
    };

    const invalid = [];
    for (const [key, message] of Object.entries(errors)) {
      const input = fields[key];
      document.getElementById(input.id + '-error').textContent = message;
      if (message) {
        input.setAttribute('aria-invalid', 'true');
        invalid.push(input);
      } else {
        input.removeAttribute('aria-invalid');
      }
    }
    return invalid;
  }

  // no backend yet, so the form just opens an email with the request
  function openDraft(data) {
    const lines = [
      ['Ім’я', data.name],
      ['Компанія', data.company],
      ['Телефон', data.phone],
      ['Електронна пошта', data.email],
      ['Тип техніки', data.device],
      ['Марка й модель', data.model],
      ['Несправність', data.problem],
      ['Згода на обробку даних', 'так'],
    ];
    draft = lines.filter(([, text]) => text).map(([label, text]) => label + ': ' + text).join('\r\n');
    draftTools.hidden = false;
    draftFallback.hidden = true;
    say('Надішліть лист із поштового застосунку. Якщо він не відкрився, скопіюйте запит.');

    const link = document.createElement('a');
    link.href = 'mailto:' + EMAIL + '?subject=' + encodeURIComponent('Запит на ремонт') + '&body=' + encodeURIComponent(draft);
    link.click();
  }

  form.noValidate = true;
  form.hidden = false;

  form.addEventListener('input', () => {
    draftTools.hidden = true;
    draftFallback.hidden = true;
    say('');
    if (checked) validate();
  });

  // Ctrl+Enter in the description sends the form
  form.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target === fields.problem) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    checked = true;
    const invalid = validate();
    if (invalid.length) {
      say(invalid.length === 1 ? 'Перевірте позначене поле.' : 'Перевірте позначені поля.');
      invalid[0].focus();
      return;
    }
    const data = {};
    for (const [key, value] of new FormData(form)) data[key] = value.trim();
    openDraft(data);
  });

  form.querySelector('.copy-draft').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(draft);
      say('Текст запиту скопійовано.');
    } catch {
      const area = draftFallback.querySelector('textarea');
      draftFallback.hidden = false;
      area.value = draft;
      area.focus();
      area.select();
      say('Виділіть і скопіюйте текст запиту.');
    }
  });

  // the OSM iframe is loaded only on click, the static picture is enough by default
  const map = document.querySelector('.map-viewport');
  const mapButton = document.querySelector('.map-load');
  let mapFrame = null;
  mapButton.hidden = false;
  mapButton.addEventListener('click', () => {
    if (mapFrame) {
      mapFrame.remove();
      mapFrame = null;
      mapButton.textContent = 'Увімкнути карту';
      return;
    }
    mapFrame = document.createElement('iframe');
    mapFrame.src = MAP_URL;
    mapFrame.title = 'Карта OpenStreetMap';
    mapFrame.referrerPolicy = 'no-referrer';
    map.append(mapFrame);
    mapButton.textContent = 'Закрити карту';
  });

  const root = document.documentElement;
  const list = document.querySelector('.repair-list');
  const rows = [...list.querySelectorAll('[data-device]')];
  const rail = document.querySelector('.repair-sticky');
  const caption = document.querySelector('.device-caption');
  const poster = document.querySelector('.device-poster');
  const shape = document.querySelector('.device-static use');
  const titles = rows.map(row => row.querySelector('h3').textContent);
  const mobile = matchMedia('(max-width: 690px)');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // titles become buttons so the preview works from the keyboard too
  const titleButtons = rows.map(row => {
    const title = row.querySelector('h3');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'repair-choose';
    button.append(...title.childNodes);
    title.append(button);
    return button;
  });

  let active = -1;
  let selected = -1; // row picked by hover, click or focus
  let selectedBy = '';
  let selectedAt = 0;
  let releaseTimer;
  let pickFrame = 0;

  function showDevice(index) {
    if (index === active) return;
    rows[active]?.removeAttribute('data-active');
    active = index;
    if (index < 0) return;
    rows[index].dataset.active = '';
    caption.textContent = titles[index];
  }

  function setShape(name) {
    shape.setAttribute('href', '#shape-' + name);
    const src = 'assets/shapes/' + name + '.webp';
    if (!reduce.matches && poster.getAttribute('src') !== src) poster.src = src;
  }

  // Without WebGL the preview follows the row closest to the reading line.
  // plate.js uses the same line when it runs.
  function pickDevice() {
    pickFrame = 0;
    if (root.classList.contains('has-plate')) return;
    const line = mobile.matches
      ? Math.min(innerHeight * 0.56, rail.offsetHeight + 225)
      : Math.max(rail.offsetHeight * 0.9, innerHeight * 0.31);
    let nearest = 0;
    let nearestDistance = Infinity;
    rows.forEach((row, i) => {
      const r = row.getBoundingClientRect();
      const distance = Math.abs(r.top + r.height / 2 - line);
      if (distance < nearestDistance) {
        nearest = i;
        nearestDistance = distance;
      }
    });
    const index = selected >= 0 ? selected : nearest;
    showDevice(index);
    setShape(rows[index].dataset.device);
  }

  function queueDevice() {
    if (!pickFrame && !root.classList.contains('has-plate')) pickFrame = requestAnimationFrame(pickDevice);
  }

  function select(index, by = '') {
    clearTimeout(releaseTimer);
    if (selected === index && selectedBy === by) return;
    selected = index;
    selectedBy = by;
    selectedAt = scrollY;
    document.dispatchEvent(new CustomEvent('repair-preview', { detail: index }));
    queueDevice();
  }

  titleButtons.forEach((button, index) => {
    button.addEventListener('click', () => select(index, 'click'));
    button.addEventListener('focus', () => {
      if (!button.matches(':focus-visible')) return;
      // on phones the sticky preview covers the top of the list
      if (mobile.matches && button.getBoundingClientRect().top < rail.getBoundingClientRect().bottom + 10) {
        button.scrollIntoView({ block: 'center' });
      }
      select(index, 'focus');
    });
  });

  list.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || selectedBy === 'focus') return;
    const row = event.target.closest('[data-device]');
    if (row) select(rows.indexOf(row), 'hover');
  }, { passive: true });
  list.addEventListener('pointerleave', () => {
    if (selectedBy === 'hover') releaseTimer = setTimeout(() => select(-1), 300);
  });
  list.addEventListener('focusout', event => {
    if (selectedBy === 'focus' && !list.contains(event.relatedTarget)) select(-1);
  });

  root.classList.add('has-visuals');
  addEventListener('scroll', () => {
    if (selected !== -1 && Math.abs(scrollY - selectedAt) > 50) select(-1);
    queueDevice();
  }, { passive: true });
  addEventListener('resize', queueDevice);
  reduce.addEventListener('change', queueDevice);
  document.addEventListener('repair-focus', event => showDevice(event.detail));
  document.addEventListener('plate-fallback', queueDevice);
  pickDevice();

  // WebGL logo animation, not loaded at all with reduced motion
  let plateLoaded = false;
  function loadPlate() {
    if (plateLoaded || reduce.matches) return;
    plateLoaded = true;
    const script = document.createElement('script');
    script.src = 'assets/plate.js';
    document.head.append(script);
  }

  function watchPlate() {
    if (reduce.matches) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      // let the page paint first
      if (window.requestIdleCallback) requestIdleCallback(loadPlate, { timeout: 350 });
      else setTimeout(loadPlate, 50);
    }, { rootMargin: '160px 0px' });
    document.querySelectorAll('.hero, .repairs, .map').forEach(el => observer.observe(el));
  }

  reduce.addEventListener('change', watchPlate);
  if (document.readyState === 'complete') watchPlate();
  else addEventListener('load', watchPlate, { once: true });
})();
