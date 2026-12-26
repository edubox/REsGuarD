const MOTIVOS = {
  no_encontrado: 'el repositorio ya no existe o ha dejado de ser público (404)',
  vacio: 'el repositorio está vacío',
  red: 'no se pudo conectar con GitHub',
  almacen: 'la carpeta de destino no está disponible',
  bundle_invalido: 'la instantánea generada no superó la verificación',
  espejo_dañado: 'el espejo guardado estaba dañado y se ha reconstruido',
  wiki: 'falló la copia de la wiki',
  release: 'falló la descarga del último release',
  retencion: 'no se pudieron borrar instantáneas antiguas',
  interrumpida: 'la copia se interrumpió por un reinicio del servicio',
  interno: 'error interno',
};

// Lo que en Radicle se dice de otra manera.
const MOTIVOS_RADICLE = {
  no_encontrado: 'este seed ya no ofrece el repositorio (puede seguir en otros)',
  red: 'no se pudo conectar con el seed',
};

export function describirMotivo(motivo, tipo = 'github') {
  if (!motivo) return '';
  const propios = tipo === 'radicle' ? MOTIVOS_RADICLE : {};
  return motivo.split('+').map((m) => propios[m] ?? MOTIVOS[m] ?? m).join('; ');
}

// Recorta a `max` unidades, con «…», sin partir un carácter por la mitad.
export function recortar(texto, max) {
  if (texto.length <= max) return texto;
  return `${texto.slice(0, Math.max(0, max - 1)).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

// El repo de Radicle es un identificador largo: se enseña el nombre del proyecto y los extremos.
export function nombreVisible(f) {
  if (f.tipo !== 'radicle') return `${f.owner}/${f.repo}`;
  return `${f.owner} (rad:${f.repo.slice(0, 4)}…${f.repo.slice(-4)})`;
}
