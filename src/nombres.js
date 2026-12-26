const NOMBRE = /^[A-Za-z0-9._-]{1,100}$/;

export function nombreValido(s) {
  return typeof s === 'string' && NOMBRE.test(s) && s !== '.' && s !== '..';
}

export function parsearRepo(texto) {
  if (typeof texto !== 'string') return null;
  const original = texto.trim();
  const esUrl = /^(git@github\.com:|(https?:\/\/)?(www\.)?github\.com\/)/i.test(original);
  const resto = original
    .replace(/^git@github\.com:/i, '')
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
  const partes = resto.split('/');
  if (partes.length < 2 || partes.includes('') || partes.includes('..')) return null;
  if (!esUrl && partes.length !== 2) return null;
  const owner = partes[0];
  const repo = partes[1].replace(/\.git$/i, '');
  if (!nombreValido(owner) || !nombreValido(repo)) return null;
  return { owner, repo };
}

// Identificador de Radicle (sin «rad:»): «z» y base58.
const RID = 'z[1-9A-HJ-NP-Za-km-z]{20,40}';
const ETIQUETA = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
// Nombre de host con al menos un punto y puerto opcional: nada de «..», usuarios ni espacios.
const SEED = `${ETIQUETA}(?:\\.${ETIQUETA})+(?::[0-9]{1,5})?`;
const RAD_WEB = new RegExp(`^(?:https://)?[^/\\s?#]+/nodes/(${SEED})/rad(?::|%3[Aa])(${RID})(?:/[^?#]*)?(?:[?#].*)?$`);
const RAD_GIT = new RegExp(`^https://(${SEED})/(${RID})\\.git/?(?:[?#].*)?$`);
const RAD_SUELTO = new RegExp(`^rad:${RID}$`);

export function parsearRadicle(texto) {
  if (typeof texto !== 'string') return null;
  const original = texto.trim();
  const m = RAD_WEB.exec(original) ?? RAD_GIT.exec(original);
  if (!m) return null;
  const [, seed, rid] = m;
  if (Number(seed.split(':')[1] ?? 0) > 65535) return null;
  return { seed, rid };
}

export function esRadSuelto(texto) {
  return typeof texto === 'string' && RAD_SUELTO.test(texto.trim());
}

// El texto llega de un servidor remoto: lo que salga de aquí se usa como nombre de carpeta.
export function nombreCarpeta(texto) {
  const limpio = (typeof texto === 'string' ? texto.slice(0, 1000) : '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+/, '')
    .slice(0, 100)
    .replace(/[-.]+$/, '');
  return limpio || 'repo';
}
