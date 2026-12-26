import { bytes, relativo, fecha, enlaceRepo, enlacesDescarga, ESTADOS } from './formato.js';
import { h, api, dato } from './dom.js';

const RESULTADOS = { ok: 'Correcta', aviso: 'Con avisos', error: 'Fallo', interrumpida: 'Interrumpida', en_curso: 'En curso' };
const CAUSAS = { sin_https: 'sin dirección https', huella: 'la huella no coincide', descarga: 'fallo al descargar' };

const pagina = document.querySelector('#repo');
const mayuscula = (texto) => `${texto.charAt(0).toUpperCase()}${texto.slice(1)}`;
const bloque = (atributos, titulo, ...hijos) => h('section', { class: 'tarjeta', ...atributos }, h('h2', {}, titulo), ...hijos);

function cabecera(f) {
  // De SQLite llega como 0 o 1, y un 0 en una condición se pintaría tal cual.
  const activa = Boolean(f.activa);
  const estado = activa ? f.estado : 'pausada';
  const enlace = enlaceRepo(f);
  const conProblema = activa && (f.estado === 'aviso' || f.estado === 'error');
  document.title = `${enlace.prefijo}${enlace.nombre} · REsGuarD`;
  return h('article', { class: `tarjeta estado-${estado}${f.en_curso || f.en_cola ? ' trabajando' : ''}` },
    h('header', {},
      h('h1', { class: 'nombre' }, h('span', { class: 'owner' }, enlace.prefijo), enlace.nombre),
      h('span', { class: 'estado' }, f.en_curso ? 'Copiando…' : f.en_cola ? 'En cola' : ESTADOS[estado] ?? estado)),
    h('p', { class: 'origen' }, h('a', { href: enlace.href, target: '_blank', rel: 'noreferrer' }, 'Ver el origen ↗')),
    conProblema && h('p', { class: 'motivo' },
      mayuscula(f.motivo_texto),
      f.estado_desde ? ` · desde el ${fecha(f.estado_desde)}` : ''),
    conProblema && f.detalle && h('p', { class: 'detalle', title: f.detalle }, f.detalle),
    h('dl', { class: 'datos' },
      dato('Última copia', relativo(f.ultima_ok), f.ultima_ok && fecha(f.ultima_ok)),
      dato('Próxima', activa ? relativo(f.proxima_copia ?? new Date().toISOString()) : '—', activa && f.proxima_copia && fecha(f.proxima_copia)),
      dato('Frecuencia', `cada ${f.frecuencia_horas} h`),
      dato('Días disponibles', String(f.dias_disponibles), `guarda ${f.dias_guardar} d`),
      dato('Espacio', bytes(f.bytes_espejo + f.bytes_instantaneas + f.bytes_release),
        `${bytes(f.bytes_instantaneas)} en instantáneas · ${bytes(f.bytes_release)} en el release`)),
    h('p', { class: 'ruta' }, f.ruta ?? 'Sin carpeta de destino'));
}

// El aviso de que el zip se está preparando: el servidor no envía nada hasta tenerlo.
let quitarAviso = null;
function avisarZip() {
  const aviso = document.querySelector('#preparando');
  aviso.textContent = 'Preparando el zip: la descarga empezará sola en unos segundos.';
  clearTimeout(quitarAviso);
  quitarAviso = setTimeout(() => { aviso.textContent = ''; }, 15000);
}

function release(r, enlaces) {
  if (!r) return bloque({ id: 'release' }, 'Último release', h('p', { class: 'ayuda' }, 'Este repositorio no tiene ningún release guardado'));
  const ficheros = r.ficheros;
  const omitidos = Array.isArray(r.omitidos) ? r.omitidos : [];
  return bloque({ id: 'release' }, 'Último release',
    h('p', { class: 'version' }, h('strong', {}, r.tag || 'Sin etiqueta'), r.titulo && r.titulo !== r.tag && ` · ${r.titulo}`),
    r.publicado && h('p', { class: 'ayuda' }, `Publicado el ${fecha(r.publicado)}`),
    ficheros.length >= 2 && h('p', {}, h('a', { class: 'boton primario', href: enlaces.zipRelease, download: true },
      `Todo en un zip (${bytes(ficheros.reduce((s, x) => s + x.bytes, 0))})`)),
    ficheros.length
      ? h('ul', { class: 'filas' }, ficheros.map((x) => h('li', {},
        h('a', { class: 'que', href: enlaces.fichero(x.nombre), download: true }, x.nombre),
        h('span', { class: 'tamano' }, bytes(x.bytes)))))
      : h('p', { class: 'ayuda' }, 'El release no tiene ficheros guardados'),
    omitidos.length > 0 && h('div', { class: 'omitidos' },
      h('h3', {}, 'No se guardaron'),
      h('ul', {}, omitidos.map((o) => h('li', {}, `${o?.nombre} (${CAUSAS[o?.causa] ?? o?.causa})`)))),
    r.notas && h('div', {}, h('h3', {}, 'Notas'), h('pre', { class: 'notas' }, r.notas)));
}

function instantaneas(titulo, lista, enlaces) {
  return bloque({}, titulo,
    lista.length
      ? h('ul', { class: 'filas' }, lista.map((i) => h('li', {},
        h('span', { class: 'que' }, fecha(i.fecha)),
        h('span', { class: 'tamano' }, bytes(i.bytes)),
        h('span', { class: 'botones' },
          h('a', { class: 'boton discreto', href: enlaces.zipInstantanea(i.nombre), download: true, onclick: avisarZip }, '.zip'),
          h('a', { class: 'boton discreto', href: enlaces.bundle(i.nombre), download: true }, '.bundle')))))
      : h('p', { class: 'ayuda' }, 'Todavía no hay instantáneas'));
}

function historial(ejecuciones) {
  return bloque({}, 'Historial de copias',
    ejecuciones.length
      ? h('ul', { class: 'filas historial' }, ejecuciones.map((e) => h('li', { class: `estado-${e.resultado}` },
        h('span', { class: 'que' }, fecha(e.inicio)),
        h('span', { class: 'resultado' }, RESULTADOS[e.resultado] ?? e.resultado,
          e.resultado === 'ok' && (e.cambios ? ' · con cambios' : ' · sin cambios')),
        e.motivo_texto && h('p', { class: 'motivo' }, mayuscula(e.motivo_texto)),
        e.detalle && h('p', { class: 'detalle', title: e.detalle }, e.detalle))))
      : h('p', { class: 'ayuda' }, 'Todavía no se ha copiado'));
}

async function cargar() {
  const id = new URLSearchParams(location.search).get('id') ?? '';
  try {
    if (!/^\d+$/.test(id)) throw new Error('Esa fuente no existe');
    const d = await api('GET', `/api/fuentes/${id}/detalle`);
    const enlaces = enlacesDescarga(d.fuente.id);
    const codigo = d.instantaneas.filter((i) => i.tipo === 'code');
    const wiki = d.instantaneas.filter((i) => i.tipo === 'wiki');
    pagina.replaceChildren(
      cabecera(d.fuente),
      release(d.release, enlaces),
      h('p', { class: 'ayuda' }, 'El .zip son los ficheros de la rama principal en esa fecha y puede tardar unos segundos en empezar. El .bundle es el repositorio entero con su historia.'),
      h('p', { class: 'banda', id: 'preparando', role: 'status' }),
      instantaneas('Instantáneas del código', codigo, enlaces),
      ...(wiki.length ? [instantaneas('Instantáneas de la wiki', wiki, enlaces)] : []),
      historial(d.ejecuciones));
    // El navegador buscó el ancla antes de que existiera.
    if (location.hash === '#release') document.querySelector('#release').scrollIntoView();
  } catch (e) {
    pagina.replaceChildren(h('div', { class: 'vacio' },
      h('strong', {}, e.message),
      h('a', { href: './' }, 'Volver a la lista')));
  }
}

cargar();
