import { unidadesAUsdc } from '@cryptoville/shared';
import { Address, FeeBumpTransaction, TransactionBuilder, scValToNative, type xdr } from '@stellar/stellar-sdk';

/**
 * Lo que dice una transacción armada por WorkVille, leído de la transacción misma (no de lo que dice la página).
 * Sirve para mostrarlo antes de firmar con la cuenta de correo (Pollar), que firma sin enseñar nada.
 */
export interface ResumenTransaccion {
  /** Cuenta que firma y paga la comisión de la red. */
  cuenta: string;
  /** Contrato al que se llama (el de garantía o el del token USDC). */
  contrato: string;
  /** Función del contrato, tal cual. */
  funcion: string;
  /** La función dicha en español. */
  accion: string;
  /** Suma de los montos en USDC que van en la transacción (null si no mueve dinero). */
  totalUsdc: string | null;
  /** Direcciones de Stellar que aparecen en los datos (cliente, proveedor, destino…), sin repetir. */
  direcciones: string[];
}

const ACCION_LEGIBLE: Record<string, string> = {
  crear_pedido: 'Pagar el pedido y dejar el dinero en garantía',
  pagar_directo: 'Pagar directo al proveedor (sin garantía)',
  marcar_entregado: 'Marcar el pedido como entregado',
  entregar_fase: 'Marcar la fase como entregada',
  liberar: 'Liberar el pago al proveedor',
  liberar_fase: 'Liberar el pago de la fase al proveedor',
  rechazar: 'Rechazar la entrega',
  pedir_cambios: 'Pedir cambios en la fase',
  abrir_disputa: 'Abrir una disputa',
  resolver: 'Resolver la disputa (árbitro)',
  reembolsar_por_vencimiento: 'Recuperar el dinero porque venció el plazo',
  cobrar_por_vencimiento: 'Cobrar porque venció el plazo de revisión',
  resolver_por_vencimiento: 'Resolver por vencimiento',
  extender: 'Extender la vida del pedido en la red',
  transfer: 'Enviar USDC',
};

/** Las funciones que sacan dinero de la cuenta que firma: solo en ellas se muestra el monto como un pago. */
export const FUNCIONES_QUE_PAGAN = new Set(['crear_pedido', 'pagar_directo', 'transfer']);

// Desde la versión 17 del SDK, los valores de Soroban son objetos con `type` (scvI128, scvAddress…), como en
// apps/api/src/stellar/cadena.ts: se recorren por ese campo y las hojas se convierten con scValToNative.
interface ValorLeido {
  type: string;
  vec?: readonly xdr.ScVal[] | null;
  map?: readonly { val: xdr.ScVal }[] | null;
}

function recorrer(valor: xdr.ScVal, montos: bigint[], direcciones: Set<string>): void {
  const v = valor as unknown as ValorLeido;
  switch (v.type) {
    case 'scvI128': {
      const n = BigInt(scValToNative(valor) as bigint);
      if (n > 0n) montos.push(n);
      return;
    }
    case 'scvAddress':
      direcciones.add(String(scValToNative(valor)));
      return;
    case 'scvVec':
      for (const x of v.vec ?? []) recorrer(x, montos, direcciones);
      return;
    case 'scvMap':
      for (const e of v.map ?? []) recorrer(e.val, montos, direcciones);
      return;
    default:
      return;
  }
}

/** Lee una transacción sin firmar (XDR). Lanza un error si no es una sola llamada a un contrato. */
export function resumirTransaccion(xdrSinFirmar: string, passphrase: string): ResumenTransaccion {
  const tx = TransactionBuilder.fromXDR(xdrSinFirmar, passphrase);
  if (tx instanceof FeeBumpTransaction) throw new Error('No es una transacción de WorkVille');
  const [op] = tx.operations;
  if (tx.operations.length !== 1 || op.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('No es una llamada a un contrato');
  }
  const llamada = op.func.invokeContract;
  const funcion = llamada.functionName.toString();
  const montos: bigint[] = [];
  const direcciones = new Set<string>();
  for (const a of llamada.args) recorrer(a, montos, direcciones);
  const total = montos.reduce((s, m) => s + m, 0n);
  return {
    cuenta: op.source ?? tx.source,
    contrato: Address.fromScAddress(llamada.contractAddress).toString(),
    funcion,
    accion: ACCION_LEGIBLE[funcion] ?? funcion,
    totalUsdc: montos.length ? unidadesAUsdc(total) : null,
    direcciones: [...direcciones],
  };
}

/** «GABC…WXYZ»: suficiente para reconocer una dirección sin ocupar toda la línea. */
export function direccionCorta(d: string): string {
  return d.length > 12 ? `${d.slice(0, 4)}…${d.slice(-4)}` : d;
}
