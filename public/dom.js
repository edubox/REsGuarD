// Lo común a las dos páginas: crear elementos y hablar con la API.

// Crea elementos sin pasar nunca por HTML: todo texto ajeno (nombres, errores de
// git o de Telegram) entra como nodo de texto.
export function h(etiqueta, atributos = {}, ...hijos) {
  const el = document.createElement(etiqueta);
  for (const [clave, valor] of Object.entries(atributos)) {
    if (valor == null || valor === false) continue;
    if (clave.startsWith('on')) el.addEventListener(clave.slice(2), valor);
    else el.setAttribute(clave, valor === true ? '' : valor);
  }
  for (const hijo of hijos.flat()) if (hijo != null && hijo !== false) el.append(hijo);
  return el;
}

export async function api(metodo, ruta, cuerpo) {
  let r;
  try {
    r = await fetch(ruta, {
      method: metodo,
      headers: cuerpo ? { 'Content-Type': 'application/json' } : undefined,
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
  } catch {
    throw new Error('No se pudo contactar con el servidor');
  }
  const datos = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw new Error(datos?.error ?? `Error ${r.status}`);
  return datos;
}

export const dato = (etiqueta, valor, nota) => h('div', {}, h('dt', {}, etiqueta), h('dd', {}, valor, nota && h('small', {}, nota)));
