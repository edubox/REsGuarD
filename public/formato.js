const UNIDADES = ['B', 'KB', 'MB', 'GB', 'TB'];

export function bytes(n) {
  if (!n) return '0 B';
  const i = Math.min(UNIDADES.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  const texto = i === 0 || v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace('.', ',');
  return `${texto} ${UNIDADES[i]}`;
}

export function relativo(iso, ahora = new Date()) {
  if (!iso) return 'nunca';
  const s = Math.round((new Date(iso) - ahora) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return s <= 0 ? 'hace un momento' : 'enseguida';
  const [n, u] = abs < 3600 ? [abs / 60, 'min'] : abs < 86400 ? [abs / 3600, 'h'] : [abs / 86400, 'd'];
  return s < 0 ? `hace ${Math.round(n)} ${u}` : `en ${Math.round(n)} ${u}`;
}

export function fecha(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
}

// Si la fecha cae dentro de las últimas `horas` (por defecto 48).
export function esReciente(iso, ahora = new Date(), horas = 48) {
  if (!iso) return false;
  // Una fecha inválida da NaN, y NaN < x es false.
  return ahora.getTime() - new Date(iso).getTime() < horas * 3600 * 1000;
}

// Cómo se nombra y adónde enlaza cada repositorio. El id de Radicle es largo: se enseñan los extremos.
export function enlaceRepo(f) {
  if (f.tipo !== 'radicle') return { prefijo: `${f.owner}/`, nombre: f.repo, href: `https://github.com/${f.owner}/${f.repo}` };
  return {
    prefijo: '',
    nombre: `${f.owner} rad:${f.repo.slice(0, 4)}…${f.repo.slice(-4)}`,
    href: `https://radicle.network/nodes/${f.seed}/rad:${f.repo}`,
  };
}

export const ESTADOS = { ok: 'Al día', aviso: 'Con avisos', error: 'Fallo', pendiente: 'Pendiente', pausada: 'En pausa' };

// La página de un repositorio y lo que se puede descargar de él.
export function enlacesDescarga(id) {
  const api = `/api/fuentes/${id}`;
  const instantanea = (nombre) => `${api}/instantaneas/${encodeURIComponent(nombre)}`;
  return {
    pagina: `repo.html?id=${id}`,
    release: `${api}/release/descargar`,
    zipRelease: `${api}/release.zip`,
    fichero: (nombre) => `${api}/release/ficheros/${encodeURIComponent(nombre)}`,
    bundle: instantanea,
    zipInstantanea: (nombre) => `${instantanea(nombre)}/zip`,
  };
}
