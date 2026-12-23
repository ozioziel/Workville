import { Account, Address, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { direccionCorta, resumirTransaccion } from './resumen-transaccion';

const cliente = Keypair.random().publicKey();
const proveedor = Keypair.random().publicKey();
const contrato = StrKey.encodeContract(Buffer.alloc(32, 7));

function armar(funcion: string, args: xdr.ScVal[]): string {
  return new TransactionBuilder(new Account(cliente, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: contrato, function: funcion, args }))
    .setTimeout(300)
    .build()
    .toXDR();
}

describe('resumen de la transacción antes de firmar', () => {
  it('lee la acción, el total y las partes de un pago con fases', () => {
    const fase = (monto: bigint) =>
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: nativeToScVal('fecha_limite', { type: 'symbol' }), val: nativeToScVal(1_900_000_000n, { type: 'u64' }) }),
        new xdr.ScMapEntry({ key: nativeToScVal('monto', { type: 'symbol' }), val: nativeToScVal(monto, { type: 'i128' }) }),
      ]);
    const r = resumirTransaccion(
      armar('crear_pedido', [
        nativeToScVal(42n, { type: 'u64' }),
        new Address(cliente).toScVal(),
        new Address(proveedor).toScVal(),
        xdr.ScVal.scvVec([fase(250_000_000n), fase(255_000_000n)]),
      ]),
      Networks.TESTNET,
    );
    expect(r.cuenta).toBe(cliente);
    expect(r.contrato).toBe(contrato);
    expect(r.funcion).toBe('crear_pedido');
    expect(r.accion).toMatch(/garantía/);
    // 25 + 25.5 USDC; el número de pedido y la fecha (u64) no cuentan como montos.
    expect(r.totalUsdc).toBe('50.5');
    expect(r.direcciones).toEqual([cliente, proveedor]);
  });

  it('un paso sin dinero no muestra monto', () => {
    const r = resumirTransaccion(armar('liberar_fase', [nativeToScVal(42n, { type: 'u64' }), nativeToScVal(0, { type: 'u32' })]), Networks.TESTNET);
    expect(r.totalUsdc).toBeNull();
    expect(r.accion).toMatch(/Liberar/);
  });

  it('una función desconocida se muestra tal cual', () => {
    expect(resumirTransaccion(armar('otra_cosa', []), Networks.TESTNET).accion).toBe('otra_cosa');
  });

  it('rechaza lo que no es una llamada a un contrato', () => {
    const pago = new TransactionBuilder(new Account(cliente, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '5' }))
      .setTimeout(300)
      .build()
      .toXDR();
    expect(() => resumirTransaccion(pago, Networks.TESTNET)).toThrow(/contrato/);
  });

  it('acorta las direcciones', () => {
    expect(direccionCorta('GABCDEFGHIJKLMNOPQRSTUVWXYZ')).toBe('GABC…WXYZ');
  });
});
