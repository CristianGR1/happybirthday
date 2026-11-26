const errors = {
  vacia: 'Escribe la contraseña para abrir.',
  incorrecta: 'Esa no es la contraseña. Inténtalo otra vez.',
  espera: 'Demasiados intentos. Espera un momento y prueba de nuevo.',
  red: 'No pude conectar. Revisa tu internet e inténtalo otra vez.',
};

const $ = (id) => document.getElementById(id);

const loading = $('loading');
const gate = $('gate');
const gift = $('gift');
const form = $('unlock-form');
const passwordInput = $('password');
const toggle = $('toggle');
const error = $('gate-error');
const submitButton = form.querySelector('button[type="submit"]');
const eyebrow = $('eyebrow');
const title = $('title');
const message = $('message');
const collage = $('collage');
const collageHint = $('collage-hint');
const lock = $('lock');
const lightbox = $('lightbox');
const stage = $('stage');
const prev = $('prev');
const next = $('next');
const counter = $('counter');
const closeLight = $('close-light');
const theme = $('theme-color');

let files = [];
let current = 0;
let lastTrigger = null;
let touchStartX = 0;

init();

toggle.addEventListener('click', () => {
  const showing = passwordInput.type === 'text';
  passwordInput.type = showing ? 'password' : 'text';
  toggle.textContent = showing ? 'Ver' : 'Ocultar';
  toggle.setAttribute('aria-label', showing ? 'Mostrar contraseña' : 'Ocultar contraseña');
  passwordInput.focus();
});

passwordInput.addEventListener('input', () => {
  error.textContent = '';
  passwordInput.removeAttribute('aria-invalid');
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submitButton.disabled) return;
  const password = passwordInput.value;
  if (!password.trim()) {
    showError('vacia');
    return;
  }

  submitButton.disabled = true;
  submitButton.textContent = 'Abriendo…';
  error.textContent = '';
  passwordInput.removeAttribute('aria-invalid');

  try {
    const response = await fetch('/api/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ password }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      showError(data.error || 'incorrecta');
      return;
    }
    await openGift();
  } catch {
    showError('red');
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'Abrir';
  }
});

lock.addEventListener('click', async () => {
  if (lightbox.open) lightbox.close();
  try {
    await fetch('/api/lock', { method: 'POST' });
  } catch {
    /* La pantalla vuelve a la contraseña aunque falle la red. */
  }
  collage.replaceChildren();
  files = [];
  passwordInput.value = '';
  error.textContent = '';
  passwordInput.removeAttribute('aria-invalid');
  showGate();
  passwordInput.focus();
});

prev.addEventListener('click', () => showSlide(current - 1));
next.addEventListener('click', () => showSlide(current + 1));
closeLight.addEventListener('click', () => lightbox.close());

lightbox.addEventListener('close', () => {
  stopSlideMedia();
  if (lastTrigger) lastTrigger.focus();
});

lightbox.addEventListener('click', (event) => {
  if (event.target === lightbox) lightbox.close();
});

stage.addEventListener('click', (event) => {
  if (event.target === stage) lightbox.close();
});

lightbox.addEventListener('keydown', (event) => {
  if (files.length < 2) return;
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    showSlide(current + 1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    showSlide(current - 1);
  }
});

stage.addEventListener('touchstart', (event) => {
  touchStartX = event.changedTouches[0].clientX;
}, { passive: true });

stage.addEventListener('touchend', (event) => {
  if (files.length < 2) return;
  const delta = event.changedTouches[0].clientX - touchStartX;
  if (delta > 50) showSlide(current - 1);
  if (delta < -50) showSlide(current + 1);
}, { passive: true });

async function init() {
  if (!window.fetch) {
    loading.textContent = 'Este teléfono no puede abrir la página.';
    return;
  }
  try {
    const response = await fetch('/api/session', { cache: 'no-store' });
    const data = await response.json();
    if (data.ok) {
      await openGift();
      return;
    }
  } catch {
    showGate();
    error.textContent = errors.red;
    return;
  }
  showGate();
  if (window.matchMedia('(min-width: 800px)').matches) passwordInput.focus();
}

async function openGift() {
  const response = await fetch('/api/gift', { cache: 'no-store' });
  if (response.status === 401) {
    showGate();
    return;
  }
  if (!response.ok) throw new Error('gift');
  renderGift(await response.json());
  showGift();
}

function renderGift(data) {
  const eyebrowText = typeof data.encabezado === 'string' ? data.encabezado.trim() : '';
  eyebrow.hidden = !eyebrowText;
  eyebrow.textContent = eyebrowText;
  title.textContent = typeof data.titulo === 'string' ? data.titulo : '';
  renderMessage(data.mensaje);

  files = (Array.isArray(data.archivos) ? data.archivos : []).flatMap((item) => {
    const url = safeMediaUrl(item?.url);
    const tipo = item?.tipo === 'video' ? 'video' : item?.tipo === 'image' ? 'image' : '';
    if (!url || !tipo) return [];
    return [{ tipo, url }];
  });

  collage.replaceChildren();
  collage.classList.toggle('is-solo', files.length === 1);
  files.forEach((item, index) => collage.append(renderItem(item, index)));
  collageHint.hidden = files.length < 2;
}

function renderMessage(text) {
  message.replaceChildren();
  for (const chunk of String(text || '').split(/\n{2,}/)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const paragraph = document.createElement('p');
    appendTextWithLinks(paragraph, trimmed);
    message.append(paragraph);
  }
}

function appendTextWithLinks(parent, text) {
  const pattern = /https?:\/\/[^\s<]+/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
    const raw = match[0];
    const href = raw.replace(/[.,;:!?)]+$/g, '');
    const safe = safeHttpUrl(href);
    if (safe) {
      const link = document.createElement('a');
      link.href = safe;
      link.textContent = safe;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      parent.append(link);
      const trailing = raw.slice(href.length);
      if (trailing) parent.append(document.createTextNode(trailing));
    } else {
      parent.append(document.createTextNode(raw));
    }
    last = match.index + raw.length;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch {
    return '';
  }
}

function safeMediaUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('/media/')) return '';
  if (url.includes('\\') || url.includes('://')) return '';
  const pathOnly = url.split('?')[0].split('#')[0];
  const segments = pathOnly.split('/');
  if (segments.some((part) => part === '..' || part === '.')) return '';
  return pathOnly;
}

function renderItem(item, index) {
  const article = document.createElement('article');
  article.className = item.tipo === 'video' ? 'polaroid is-video' : 'polaroid';
  article.style.animationDelay = `${Math.min(index, 14) * 45}ms`;

  const frame = document.createElement('div');
  frame.className = 'frame';

  if (item.tipo === 'video') {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.tabIndex = -1;
    video.setAttribute('playsinline', '');
    video.src = `${item.url}#t=0.1`;
    frame.append(video);
  } else {
    const img = document.createElement('img');
    img.alt = '';
    img.src = item.url;
    img.decoding = 'async';
    if (index > 3) img.loading = 'lazy';
    frame.append(img);
  }

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'open';
  button.setAttribute('aria-label', item.tipo === 'video' ? 'Ver video' : 'Ver foto');
  if (item.tipo === 'video') {
    const play = document.createElement('span');
    play.className = 'play';
    play.setAttribute('aria-hidden', 'true');
    button.append(play);
  }
  button.addEventListener('click', () => openAt(index, button));

  frame.append(button);
  article.append(frame);
  return article;
}

function openAt(index, trigger) {
  if (!files.length) return;
  lastTrigger = trigger || null;
  if (typeof lightbox.showModal !== 'function') {
    window.open(files[index].url, '_blank', 'noopener');
    return;
  }
  showSlide(index);
  if (!lightbox.open) lightbox.showModal();
}

function showSlide(index) {
  const count = files.length;
  if (!count) return;
  current = (index + count) % count;
  const item = files[current];
  stopSlideMedia();
  stage.replaceChildren();

  if (item.tipo === 'video') {
    const video = document.createElement('video');
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.src = item.url;
    video.addEventListener('error', () => {
      const note = document.createElement('p');
      note.className = 'video-error';
      note.textContent = 'Este video no se puede reproducir en este teléfono.';
      stage.append(note);
    });
    stage.append(video);
  } else {
    const img = document.createElement('img');
    img.alt = 'Foto';
    img.src = item.url;
    stage.append(img);
  }

  const several = count > 1;
  prev.hidden = !several;
  next.hidden = !several;
  counter.hidden = !several;
  counter.textContent = several ? `${current + 1} / ${count}` : '';
}

function stopSlideMedia() {
  const video = stage.querySelector('video');
  if (!video) return;
  video.pause();
  video.removeAttribute('src');
  video.load();
}

function showError(code) {
  error.textContent = errors[code] || errors.incorrecta;
  passwordInput.setAttribute('aria-invalid', 'true');
  gate.classList.remove('shake');
  void gate.offsetWidth;
  gate.classList.add('shake');
  passwordInput.focus();
  passwordInput.select();
}

function showGate() {
  document.body.classList.remove('mode-gift');
  document.body.classList.add('mode-gate');
  gift.hidden = true;
  gate.hidden = false;
  loading.hidden = true;
  document.title = 'Para ti';
  theme.content = '#1a1210';
}

function showGift() {
  document.body.classList.remove('mode-gate');
  document.body.classList.add('mode-gift');
  gate.hidden = true;
  gift.hidden = false;
  loading.hidden = true;
  document.title = title.textContent || 'Para ti';
  theme.content = '#f3eee6';
}
