import { supabase } from './supabase';

/** Error de la API con el mensaje en español que devuelve el servidor. */
export class ErrorApi extends Error {
  constructor(
    readonly estado: number,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

/**
 * Cuánto se espera a la API. Enviar una transacción espera a que la red la confirme (unos segundos, a veces más),
 * así que el margen es amplio; pasado eso, la persona ve un error en vez de un botón que gira para siempre.
 */
const ESPERA_MAXIMA_MS = 60_000;

/** Llama a la API de WorkVille (escrituras). Agrega la sesión si existe. */
export async function api<T = unknown>(ruta: string, opciones: { metodo?: string; cuerpo?: unknown } = {}): Promise<T> {
  const { data } = await supabase().auth.getSession();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
  const corte = new AbortController();
  const reloj = setTimeout(() => corte.abort(), ESPERA_MAXIMA_MS);
  let r: Response;
  let texto: string;
  try {
    r = await fetch(`/api${ruta}`, {
      method: opciones.metodo ?? (opciones.cuerpo === undefined ? 'GET' : 'POST'),
      headers,
      body: opciones.cuerpo === undefined ? undefined : JSON.stringify(opciones.cuerpo),
      signal: corte.signal,
    });
    texto = await r.text();
  } catch {
    // Código 0: no hubo respuesta (sin internet, servidor caído o se pasó el tiempo). No es un 401: no cierra la sesión.
    throw new ErrorApi(
      0,
      corte.signal.aborted
        ? 'WorkVille tardó demasiado en responder. Si estabas firmando un pago, revisa «Mis pedidos» antes de intentar de nuevo.'
        : 'No hay conexión con WorkVille. Revisa tu internet e intenta de nuevo.',
    );
  } finally {
    clearTimeout(reloj);
  }
  let json: { mensaje?: string | string[] } | null = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    // Una página de error del proxy (502, 504…) en vez de JSON.
    if (!r.ok) throw new ErrorApi(r.status, `El servidor no respondió bien (código ${r.status}). Intenta en un momento.`);
    throw new ErrorApi(r.status, 'La respuesta del servidor no se pudo leer. Intenta de nuevo.');
  }
  if (!r.ok) {
    const m = json?.mensaje;
    throw new ErrorApi(r.status, Array.isArray(m) ? m.join('. ') : (m ?? 'Algo salió mal'));
  }
  return json as T;
}

export function mensajeDeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'object' && e !== null && 'message' in e) return String((e as { message: unknown }).message);
  return 'Algo salió mal';
}
