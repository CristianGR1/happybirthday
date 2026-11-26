import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import QRCode from 'qrcode';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(rootDir, 'public');
const mediaDir = path.join(rootDir, 'media');
const messageFile = path.join(rootDir, 'content', 'message.json');
const printTemplate = path.join(rootDir, 'views', 'imprimir.html');

loadEnv(path.join(rootDir, '.env'));

const PORT = Number(process.env.PORT) || 3000;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error('PORT no es válido.');
  process.exit(1);
}

const PASSWORD_RAW = process.env.PASSWORD ?? '';
const PASSWORD_NORMALIZED = normalize(PASSWORD_RAW);
if (!PASSWORD_NORMALIZED) {
  console.error('Falta PASSWORD en el archivo .env');
  process.exit(1);
}

const SECRET = (process.env.SECRET || '').trim();
if (SECRET.length < 24) {
  console.error('Falta SECRET en .env, de al menos 24 caracteres.');
  process.exit(1);
}

const publicUrl = resolvePublicUrl();
const provisional = isProvisional(publicUrl);

fs.mkdirSync(mediaDir, { recursive: true });
fs.mkdirSync(path.dirname(messageFile), { recursive: true });

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.mov']);
const SKIP_NAMES = new Set(['thumbs.db', 'desktop.ini']);
const warned = new Set();
const fails = new Map();
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILS = 30;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
let lastLogged = -1;

const fallbackCopy = {
  encabezado: 'Con cariño',
  titulo: 'Feliz cumpleaños',
  mensaje: 'Hoy quería que abrieras esto y encontraras algo hecho solo para ti.',
  tituloTarjeta: 'Esto es para ti',
  textoTarjeta: 'Escanea el código con la cámara de tu teléfono.',
  pistaTarjeta: 'Después, escribe la contraseña que te hicieron llegar.',
};

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join('; '),
  );
  next();
});

app.use(express.json({ limit: '2kb' }));

app.get('/api/session', (req, res) => {
  noStore(res);
  res.json({ ok: isAuthed(req) });
});

app.post('/api/unlock', async (req, res) => {
  noStore(res);
  if (tooMany(req)) {
    res.status(429).json({ ok: false, error: 'espera' });
    return;
  }

  const incoming = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!normalize(incoming)) {
    res.status(400).json({ ok: false, error: 'vacia' });
    return;
  }

  if (!sameWord(incoming)) {
    await delay(250);
    noteFail(req);
    res.status(401).json({ ok: false, error: 'incorrecta' });
    return;
  }

  clearFails(req);
  res.setHeader('Set-Cookie', sessionCookie(req));
  res.json({ ok: true });
});

app.post('/api/lock', (req, res) => {
  noStore(res);
  res.setHeader('Set-Cookie', 'gift=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
  res.json({ ok: true });
});

app.get('/api/gift', (req, res) => {
  noStore(res);
  if (!isAuthed(req)) {
    res.status(401).json({ ok: false });
    return;
  }
  const copy = loadCopy();
  const archivos = listMedia();
  logGallery(archivos.length);
  res.json({
    encabezado: copy.encabezado,
    titulo: copy.titulo,
    mensaje: copy.mensaje,
    archivos,
  });
});

app.use('/api', (req, res) => {
  noStore(res);
  res.status(404).json({ ok: false });
});

app.get('/imprimir', (req, res) => {
  let template;
  try {
    template = fs.readFileSync(printTemplate, 'utf8');
  } catch (err) {
    console.error(err);
    res.status(500).type('html').send('No pude preparar la tarjeta.');
    return;
  }

  const copy = loadCopy();
  const page = fill(template, {
    TITULO_TARJETA: escapeHtml(copy.tituloTarjeta),
    TEXTO_TARJETA: escapeHtml(copy.textoTarjeta),
    PISTA_TARJETA: escapeHtml(copy.pistaTarjeta),
    URL_PUBLICA: escapeHtml(publicUrl),
    TEXTO_BOTON: escapeHtml(provisional ? 'Imprimir prueba (no enviar)' : 'Imprimir tarjeta'),
    MARCA_PRUEBA: provisional ? '<p class="proof">Prueba · no enviar</p>' : '',
    AVISO_ENVIO: provisional
      ? '<p class="warn"><strong>Todavía no la envíes.</strong> Este QR abre solo en tu computadora. Cuando la página esté publicada en internet, cambia PUBLIC_URL en el archivo .env, reinicia y vuelve a imprimir.</p>'
      : '',
    BLOQUE_PALABRA: isLoopback(req)
      ? `<p class="secret"><strong>Contraseña, solo en esta pantalla:</strong> ${escapeHtml(PASSWORD_RAW.trim())}<br>No se imprime. Dila en persona, por teléfono o en una nota aparte. Mayúsculas y acentos no importan.</p>`
      : '',
  });

  noStore(res);
  res.type('html').send(page);
});

app.get('/qr.png', async (req, res) => {
  try {
    const png = await QRCode.toBuffer(publicUrl, {
      errorCorrectionLevel: 'H',
      type: 'png',
      width: 1600,
      margin: 4,
      color: { dark: '#2c1810ff', light: '#ffffffff' },
    });
    noStore(res);
    res.type('png').send(png);
  } catch (err) {
    console.error(err);
    res.status(500).end();
  }
});

app.get(/^\/media\/(.+)$/, (req, res) => {
  if (!isAuthed(req)) {
    res.status(401).end();
    return;
  }

  const resolved = resolveMedia(req.params[0]);
  if (!resolved) {
    res.status(404).end();
    return;
  }

  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('Content-Disposition', 'inline');
  res.type(resolved.mime);
  res.sendFile(resolved.full, (err) => {
    if (!err || res.headersSent) return;
    res.status(err.statusCode || 404).end();
  });
});

app.use(express.static(publicDir, {
  index: 'index.html',
  dotfiles: 'ignore',
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-cache');
  },
}));

app.use((req, res) => {
  res
    .status(404)
    .type('html')
    .send('<!DOCTYPE html><html lang="es"><meta charset="utf-8"><title>No está</title><p>Esta página no está aquí. <a href="/">Volver</a></p>');
});

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') {
    noStore(res);
    res.status(400).json({ ok: false, error: 'vacia' });
    return;
  }
  console.error(err);
  if (!res.headersSent) res.status(500).json({ ok: false });
});

// Listed so the published site includes the gift files.
fs.readdirSync(new URL('./media/', import.meta.url));
const initialCount = listMedia().length;
logGallery(initialCount);

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('Regalo listo.');
  console.log(`Abrir:    http://localhost:${PORT}`);
  console.log(`Imprimir: http://localhost:${PORT}/imprimir`);
  console.log(`Fotos y videos: ${mediaDir}`);
  const lans = lanAddresses();
  if (lans.length) {
    console.log('Para probar con el teléfono, en la misma wifi:');
    for (const url of lans) console.log(`  ${url}`);
  }
  if (provisional) {
    console.log('El QR todavía apunta a tu computadora. No lo envíes así.');
    console.log(`Ahora mismo el QR abre: ${publicUrl}`);
  } else {
    console.log(`El QR abre: ${publicUrl}`);
  }
  console.log('');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error(`El puerto ${PORT} ya está en uso.`);
  else console.error(err);
  process.exit(1);
});

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function resolvePublicUrl() {
  const fallback = `http://localhost:${PORT}`;
  const raw = (process.env.PUBLIC_URL || fallback).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    console.error('PUBLIC_URL no es una dirección válida.');
    process.exit(1);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    console.error('PUBLIC_URL debe empezar por http:// o https://');
    process.exit(1);
  }
  url.hash = '';
  url.search = '';
  let text = url.toString();
  if (text.endsWith('/') && url.pathname === '/') text = text.slice(0, -1);
  return text;
}

function isProvisional(value) {
  const { hostname } = new URL(value);
  if (
    hostname === 'localhost'
    || hostname === '::1'
    || hostname === '0.0.0.0'
    || hostname.endsWith('.local')
  ) {
    return true;
  }
  const match = hostname.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function normalize(value) {
  return String(value || '')
    .trim()
    .toLocaleLowerCase('es')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function sameWord(input) {
  const left = crypto.createHash('sha256').update(PASSWORD_NORMALIZED).digest();
  const right = crypto.createHash('sha256').update(normalize(input)).digest();
  return crypto.timingSafeEqual(left, right);
}

function makeToken() {
  const exp = Date.now() + SESSION_MS;
  const body = `v1.${exp}`;
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      return '';
    }
  }
  return '';
}

function isAuthed(req) {
  const token = readCookie(req, 'gift');
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [version, expRaw, sig] = parts;
  if (version !== 'v1' || !/^\d+$/.test(expRaw)) return false;
  if (Number(expRaw) < Date.now()) return false;
  const expected = crypto.createHmac('sha256', SECRET).update(`${version}.${expRaw}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sessionCookie(req) {
  const parts = [
    `gift=${encodeURIComponent(makeToken())}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_MS / 1000)}`,
    'SameSite=Lax',
  ];
  if (req.secure) parts.push('Secure');
  return parts.join('; ');
}

function clientIp(req) {
  return (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}

function isLoopback(req) {
  const ip = clientIp(req);
  return ip === '127.0.0.1' || ip === '::1';
}

function tooMany(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const recent = (fails.get(ip) || []).filter((time) => now - time < WINDOW_MS);
  fails.set(ip, recent);
  return recent.length >= MAX_FAILS;
}

function noteFail(req) {
  const ip = clientIp(req);
  const recent = fails.get(ip) || [];
  recent.push(Date.now());
  fails.set(ip, recent);
}

function clearFails(req) {
  fails.delete(clientIp(req));
}

function textField(value, fallback, allowEmpty = false) {
  if (typeof value !== 'string') return fallback;
  const normalized = value.replace(/\r\n/g, '\n').trim();
  if (!normalized && !allowEmpty) return fallback;
  return normalized;
}

function loadCopy() {
  try {
    const raw = fs.readFileSync(messageFile, 'utf8').replace(/^\uFEFF/, '');
    const data = JSON.parse(raw);
    return {
      encabezado: textField(data.encabezado, fallbackCopy.encabezado, true),
      titulo: textField(data.titulo, fallbackCopy.titulo),
      mensaje: textField(data.mensaje, fallbackCopy.mensaje),
      tituloTarjeta: textField(data.tituloTarjeta, fallbackCopy.tituloTarjeta),
      textoTarjeta: textField(data.textoTarjeta, fallbackCopy.textoTarjeta),
      pistaTarjeta: textField(data.pistaTarjeta, fallbackCopy.pistaTarjeta),
    };
  } catch (err) {
    console.error('No pude leer content/message.json:', err.message);
    return { ...fallbackCopy };
  }
}

function listMedia() {
  const items = [];
  walk(mediaDir, '', items, 0);
  items.sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'es', { numeric: true, sensitivity: 'base' }));
  return items.map(({ tipo, url }) => ({ tipo, url }));
}

function walk(dir, rel, items, depth) {
  if (depth > 5) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error('No pude leer', dir, err.message);
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (SKIP_NAMES.has(entry.name.toLowerCase())) continue;
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, nextRel, items, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();
    let tipo = '';
    if (IMAGE_EXT.has(ext)) tipo = 'image';
    else if (VIDEO_EXT.has(ext)) tipo = 'video';
    if (!tipo) {
      if (!warned.has(nextRel)) {
        warned.add(nextRel);
        console.warn(`No muestro ${nextRel}. Usa jpg, png, webp, gif, mp4 o webm.`);
      }
      continue;
    }
    items.push({ tipo, url: mediaUrl(nextRel), sortKey: `${entry.name}\t${nextRel}` });
  }
}

function mediaUrl(rel) {
  return `/media/${rel.split('/').map(encodeURIComponent).join('/')}`;
}

function resolveMedia(rel) {
  const segments = String(rel).split(/[/\\]+/);
  if (!segments.length || segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    return null;
  }
  const root = path.resolve(mediaDir);
  const full = path.resolve(root, ...segments);
  if (!isInsideRoot(root, full)) return null;
  const ext = path.extname(full).toLowerCase();
  const mime = MIME[ext];
  if (!mime) return null;
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  return { full, mime };
}

function isInsideRoot(root, full) {
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return full.toLowerCase().startsWith(prefix.toLowerCase());
}

function logGallery(count) {
  if (count === lastLogged) return;
  lastLogged = count;
  if (count === 0) console.log('La carpeta media está vacía. Ahí van las fotos y los videos.');
  else console.log(`La galería tiene ${count} ${count === 1 ? 'archivo' : 'archivos'}.`);
}

function lanAddresses() {
  const urls = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const v4 = entry.family === 'IPv4' || entry.family === 4;
      if (v4 && !entry.internal) urls.push(`http://${entry.address}:${PORT}`);
    }
  }
  return urls;
}

function noStore(res) {
  res.setHeader('Cache-Control', 'no-store');
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fill(template, map) {
  return template.replace(/%%([A-Z0-9_]+)%%/g, (full, key) => (
    Object.prototype.hasOwnProperty.call(map, key) ? String(map[key]) : full
  ));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
