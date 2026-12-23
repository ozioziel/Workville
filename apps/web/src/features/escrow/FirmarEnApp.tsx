import { enlacePagina, esHashValido, type Parte } from '@cryptoville/shared';
import { useState } from 'react';
import { ErrorApi, api, mensajeDeError } from '../../lib/api';
import { obtenerConfig } from '../../lib/config';
import { avisarCambioDeSaldo } from '../rampas/datos';
import { useEstado } from '../../ui/estado';
import { Aviso, Copiar } from '../../ui/components/basicos';
import { Icono } from '../../ui/components/Iconos';
import { useSesion } from '../auth/sesion';
import { CanceladoPorUsuario } from '../auth/wallet';
import { FUNCIONES_QUE_PAGAN, direccionCorta, resumirTransaccion, type ResumenTransaccion } from './resumen-transaccion';

type Etapa = 'listo' | 'armando' | 'confirmando' | 'firmando' | 'enviando';

const TEXTO: Record<Etapa, string> = {
  listo: 'Firmar con mi wallet',
  armando: 'Armando la transacción…',
  confirmando: 'Revisa lo que vas a firmar',
  firmando: 'Firma en tu wallet…',
  enviando: 'Enviando a la red…',
};

export interface DatosExtraPaso {
  a_favor_de?: Parte;
  motivo?: string;
  decision?: string;
  /** Contrato v2: fase del pedido y resultado de una disputa. */
  fase?: number;
  resultado?: 'Cliente' | 'Proveedor' | 'Mitad';
  /** Retiro al banco: cuál. */
  rampa_id?: string;
}

/**
 * Firmar un paso del contrato dentro de la app, sin Stellar Lab:
 * WorkVille arma la transacción, tu wallet la firma (en tu dispositivo) y WorkVille la envía y la verifica.
 * - tipo "paso_pedido": contrato v1 · "paso_v2": fases del contrato v2 · "pago_directo": pago sin garantía
 *   · "pago_local": pago único del local extra (no es de un pedido) · "retiro_rampa": mandar USDC a la rampa para cobrarlo en el banco.
 */
export function FirmarEnApp({
  pedidoId,
  accion,
  etiqueta,
  extra,
  tipo = 'paso_pedido',
  texto,
  deshabilitado,
  onListo,
}: {
  /** Pedido del paso (no hace falta en el pago del local extra). */
  pedidoId?: string;
  accion?: string;
  etiqueta: string;
  extra?: DatosExtraPaso;
  tipo?: 'paso_pedido' | 'paso_v2' | 'pago_directo' | 'pago_local' | 'retiro_rampa';
  /** Texto del botón (por defecto, «Firmar con mi wallet»). */
  texto?: string;
  deshabilitado?: boolean;
  onListo: () => void;
}) {
  const { walletParaFirmar, firmarTransaccion, firmante } = useSesion();
  const { avisar } = useEstado();
  const config = obtenerConfig();
  const [etapa, setEtapa] = useState<Etapa>('listo');
  const [error, setError] = useState<string | null>(null);
  // Con la cuenta de correo (Pollar) nadie muestra qué se firma: WorkVille lo lee de la transacción y espera el «sí».
  const [porConfirmar, setPorConfirmar] = useState<{ resumen: ResumenTransaccion | null; responder: (si: boolean) => void } | null>(null);
  const conCorreo = firmante?.metodo === 'pollar';

  const firmar = async () => {
    setError(null);
    const cargando = avisar(`${etiqueta}: armando la transacción…`, 'cargando');
    try {
      setEtapa('armando');
      const wallet = await walletParaFirmar();
      // El árbitro es una cuenta multifirma: la transacción sale de esa cuenta y la firma la wallet
      // de uno de sus firmantes (la red revisa que tenga peso suficiente).
      const direccion = accion === 'resolver' && config.arbitro ? config.arbitro : wallet;
      const preparada = await api<{ id: string; xdr: string }>('/transacciones/preparar', {
        cuerpo: { tipo, pedido_id: pedidoId, accion, direccion, ...extra },
      });
      if (conCorreo) {
        setEtapa('confirmando');
        let resumen: ResumenTransaccion | null = null;
        try {
          resumen = resumirTransaccion(preparada.xdr, config.passphrase ?? '');
        } catch {
          resumen = null;
        }
        const si = await new Promise<boolean>((responder) => setPorConfirmar({ resumen, responder }));
        setPorConfirmar(null);
        if (!si) throw new CanceladoPorUsuario();
      }
      setEtapa('firmando');
      const firmada = await firmarTransaccion(preparada.xdr, wallet);
      setEtapa('enviando');
      await enviarFirmada(preparada.id, firmada);
      avisar(`Listo: ${etiqueta.toLowerCase()} (verificado en la red)`, 'exito', cargando);
      avisarCambioDeSaldo();
      onListo();
    } catch (e) {
      if (e instanceof CanceladoPorUsuario) {
        avisar('Cancelaste la firma: no se hizo nada', 'info', cargando);
      } else {
        avisar('No se pudo completar el paso', 'error', cargando);
        setError(mensajeDeError(e));
      }
    } finally {
      setEtapa('listo');
    }
  };

  return (
    <div className="pila-compacta">
      <button type="button" className="boton boton-primario" disabled={deshabilitado || etapa !== 'listo'} onClick={firmar}>
        <Icono nombre="escudo" /> {etapa === 'listo' ? (texto ?? TEXTO.listo) : TEXTO[etapa]}
      </button>
      {porConfirmar && <ConfirmarFirma etiqueta={etiqueta} {...porConfirmar} />}
      <span className="tenue pequeno">
        {conCorreo ? 'Antes de firmar con tu cuenta de correo, WorkVille te muestra qué vas a firmar.' : 'Tu wallet te muestra qué firmas.'} WorkVille nunca tiene tus
        llaves.
      </span>
      {error && <Aviso tipo="peligro">{error}</Aviso>}
      {pedidoId && accion && (tipo === 'paso_v2' || tipo === 'pago_directo') && (
        <FirmarFueraV2 pedidoId={pedidoId} accion={accion} tipo={tipo} etiqueta={etiqueta} extra={extra} deshabilitado={deshabilitado} onListo={onListo} />
      )}
    </div>
  );
}

/**
 * Envía la transacción ya firmada. Si no hubo respuesta o el servidor falló (no un rechazo), la reenvía una vez:
 * es la misma transacción firmada y la red la incluye una sola vez, así que no hace falta firmar de nuevo.
 */
async function enviarFirmada(id: string, xdrFirmado: string): Promise<void> {
  const enviar = () => api('/transacciones/enviar', { cuerpo: { id, xdr_firmado: xdrFirmado } });
  try {
    await enviar();
  } catch (e) {
    if (!(e instanceof ErrorApi) || (e.estado !== 0 && e.estado < 500)) throw e;
    await new Promise((r) => setTimeout(r, 2000));
    await enviar();
  }
}

/** Lo que dice la transacción, leído de ella misma, con los botones para firmarla o no. */
function ConfirmarFirma({ etiqueta, resumen, responder }: { etiqueta: string; resumen: ResumenTransaccion | null; responder: (si: boolean) => void }) {
  return (
    <Aviso tipo="aviso">
      <p>
        <strong>Revisa antes de firmar.</strong> Esto es lo que dice la transacción que vas a firmar con tu cuenta de correo:
      </p>
      {resumen ? (
        <ul>
          <li>{resumen.accion}</li>
          {resumen.totalUsdc && (
            <li>
              {FUNCIONES_QUE_PAGAN.has(resumen.funcion) ? 'Sale de tu cuenta' : 'Monto'}: <strong>{resumen.totalUsdc} USDC</strong>
            </li>
          )}
          {resumen.direcciones.length > 0 && <li>Cuentas: {resumen.direcciones.map(direccionCorta).join(', ')}</li>}
          <li>Contrato: {direccionCorta(resumen.contrato)}</li>
        </ul>
      ) : (
        <p>{etiqueta}. WorkVille no pudo leer el detalle: si no esperabas esta firma, cancela.</p>
      )}
      <div className="fila">
        <button type="button" className="boton boton-primario" onClick={() => responder(true)}>
          Firmar
        </button>
        <button type="button" className="boton" onClick={() => responder(false)}>
          Cancelar
        </button>
      </div>
    </Aviso>
  );
}

/**
 * Respaldo del contrato v2 para cuando la wallet no puede firmar dentro de la app:
 * WorkVille arma la transacción, la persona la firma en Stellar Lab (o en otra wallet) y pega aquí
 * el hash (si ya la envió) o la transacción firmada (para que WorkVille la envíe). En los dos casos la API la verifica.
 */
function FirmarFueraV2({
  pedidoId,
  accion,
  tipo,
  etiqueta,
  extra,
  deshabilitado,
  onListo,
}: {
  pedidoId: string;
  accion: string;
  tipo: 'paso_v2' | 'pago_directo';
  etiqueta: string;
  extra?: DatosExtraPaso;
  deshabilitado?: boolean;
  onListo: () => void;
}) {
  const { usuario } = useSesion();
  const { avisar } = useEstado();
  const config = obtenerConfig();
  // El árbitro firma con la wallet del árbitro del contrato; el resto, con la wallet de su cuenta.
  const [direccion, setDireccion] = useState(() => (accion === 'resolver' && config.arbitro ? config.arbitro : (usuario?.direccion ?? '')));
  const [preparada, setPreparada] = useState<{ id: string; xdr: string } | null>(null);
  const [respuesta, setRespuesta] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const texto = respuesta.trim();
  const esHash = esHashValido(texto);

  const preparar = async () => {
    setError(null);
    setOcupado(true);
    try {
      setPreparada(await api<{ id: string; xdr: string }>('/transacciones/preparar', { cuerpo: { tipo, pedido_id: pedidoId, accion, direccion: direccion.trim(), ...extra } }));
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setOcupado(false);
    }
  };

  const registrar = async () => {
    setError(null);
    setOcupado(true);
    try {
      if (esHash) {
        // Ya se envió desde el Lab: la API busca la transacción en la red y revisa que sea este paso.
        await api(`/pedidos/${pedidoId}/fases/pasos`, {
          cuerpo: { accion, hash: texto.toLowerCase(), fase: extra?.fase, resultado: extra?.resultado, motivo: extra?.motivo, decision: extra?.decision },
        });
      } else {
        if (!preparada) throw new Error('Primero arma la transacción (paso 1)');
        await api('/transacciones/enviar', { cuerpo: { id: preparada.id, xdr_firmado: texto } });
      }
      avisar(`Listo: ${etiqueta.toLowerCase()} (verificado en la red)`, 'exito');
      avisarCambioDeSaldo();
      onListo();
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <details className="pequeno">
      <summary>¿Tu wallet no firma aquí? Hazlo en Stellar Lab</summary>
      <div className="paso-lab">
        <ol className="lista-pasos">
          <li>
            Wallet con la que vas a firmar:
            <input aria-label="Wallet con la que vas a firmar" className="campo" value={direccion} onChange={(e) => setDireccion(e.target.value.trim())} spellCheck={false} placeholder="G…" />
            <button type="button" className="boton boton-chico" disabled={deshabilitado || ocupado || !/^G[A-Z2-7]{55}$/.test(direccion)} onClick={preparar}>
              {ocupado && !preparada ? 'Armando…' : 'Armar la transacción'}
            </button>
          </li>
          {preparada && (
            <>
              <li>
                Copia la transacción (sin firmar):
                <textarea aria-label="Transacción sin firmar" className="campo" rows={3} readOnly value={preparada.xdr} spellCheck={false} />
                <Copiar texto={preparada.xdr} />
              </li>
              <li>
                <a className="boton boton-chico" href={enlacePagina('firmar-tx', config.red)} target="_blank" rel="noreferrer">
                  Abrir «Sign transaction» en Stellar Lab <Icono nombre="enlace" tamano={14} />
                </a>{' '}
                Pégala, firma con tu wallet y después: o la envías desde el Lab («Submit») y copias el <strong>hash</strong>, o copias la{' '}
                <strong>transacción firmada</strong>. Vence en unos minutos: si tardas, vuelve a armarla.
              </li>
            </>
          )}
          <li>
            Pega aquí el hash (64 caracteres) o la transacción firmada:
            <textarea aria-label="Hash o transacción firmada" className="campo" rows={2} value={respuesta} onChange={(e) => setRespuesta(e.target.value)} spellCheck={false} />
            <button type="button" className="boton boton-primario boton-chico" disabled={ocupado || !texto || (!esHash && !preparada)} onClick={registrar}>
              {ocupado && preparada ? 'Verificando…' : esHash ? 'Registrar el paso con este hash' : 'Enviar la transacción firmada'}
            </button>
          </li>
        </ol>
        <span className="tenue">WorkVille revisa en la red que la transacción sea exactamente este paso (contrato, función, partes y montos).</span>
        {error && <Aviso tipo="peligro">{error}</Aviso>}
      </div>
    </details>
  );
}
