// Fallo C1 de la auditoría (dic 2026): un pedido creado a mano en el contrato v2 con el número de un pedido de
// WorkVille, pero con otro proveedor y montos de 1 stroop, no puede dejarlo como pagado.
import { ConflictException } from '@nestjs/common';
import { PagosService } from '../src/pagos/pagos.service';

const CLIENTE = 'GCLIENTE';
const PROVEEDOR = 'GPROVEEDOR';
const FECHA = new Date('2100-01-01T00:00:00Z');

function armar(enCadena: unknown) {
  const cambios: unknown[] = [];
  const pedido = {
    id: 'p1',
    numero: 123456789n,
    contrato: 'v2',
    metodo_pago: 'garantia',
    estado: 'aceptado',
    direccion_cliente: null,
    direccion_proveedor: PROVEEDOR,
    cliente: { id: 'c', direccion: CLIENTE },
    proveedor: { id: 'p', direccion: PROVEEDOR },
  };
  const tx = {
    fase: { updateMany: async (q: { data: unknown }) => { cambios.push({ fase: q.data }); return { count: 1 }; } },
    pedido: { update: async (q: { data: unknown }) => { cambios.push({ pedido: q.data }); return {}; } },
  };
  const prisma = {
    pedido: { findUniqueOrThrow: async () => pedido },
    wallet: { findMany: async () => [] },
    fase: { findMany: async () => [{ monto_usdc: '100', fecha_limite: FECHA }] },
    $transaction: async (f: (t: typeof tx) => unknown) => f(tx),
  };
  const config = { stellar: { contratoV2Id: 'CCONTRATOV2', red: 'testnet' } };
  const servicio = new PagosService(prisma as never, {} as never, { leer: async () => enCadena } as never, {} as never, {} as never, {} as never, config as never, {} as never);
  return { servicio, cambios };
}

const fase = (monto: bigint) => ({ monto, fecha_limite: BigInt(FECHA.getTime() / 1000), estado: ['EnCurso'], entregada_en: 0n, huella: new Uint8Array(32), cambios: 0, disputa_desde: 0n, ganador: ['Ninguno'] });

describe('sincronizar un pedido v2 con el contrato', () => {
  it('no copia un pedido falso (otro proveedor y 1 stroop)', async () => {
    const { servicio, cambios } = armar({ cliente: CLIENTE, proveedor: 'GOTRA_WALLET_DEL_CLIENTE', fases: [fase(1n)] });
    await expect(servicio.sincronizar('p1')).rejects.toBeInstanceOf(ConflictException);
    expect(cambios).toEqual([]);
  });

  it('copia el pedido acordado', async () => {
    const { servicio, cambios } = armar({ cliente: CLIENTE, proveedor: PROVEEDOR, fases: [fase(1_000_000_000n)] });
    await servicio.sincronizar('p1');
    expect(cambios.at(-1)).toEqual({ pedido: { estado: 'pagado' } });
  });
});
