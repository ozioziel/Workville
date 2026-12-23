// Correcciones de la auditoría de diciembre de 2026 que dependen de la base y de Supabase Auth (C2, A7, M19).
import { randomBytes } from 'node:crypto';
import { ModeracionService } from '../src/moderacion/moderacion.module';
import { clienteCon, con, usarApp, type Sesion } from './ayudas';

const t = usarApp();
const hash = () => randomBytes(32).toString('hex');
const enDias = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

/** Pedido de `cli` al servicio, aceptado por el proveedor (sin pagar). */
async function pedidoAceptado(cli: Sesion, prov: Sesion, servicioId: string): Promise<string> {
  const p = await t.http().post('/api/pedidos').set(con(cli)).send({ servicio_id: servicioId, detalle: 'Necesito esto para el viernes' }).expect(201);
  await t.http().post(`/api/pedidos/${p.body.id}/aceptar`).set(con(prov)).send({ fecha_limite: enDias(3) }).expect(200);
  return p.body.id as string;
}

describe('C2: cuenta tomada cambiando la contraseña de Supabase', () => {
  it('el dueño de la wallet vuelve a entrar y la sesión de quien cambió la contraseña se cierra', async () => {
    const dueno = await t.entrar();
    // Quien robó la sesión cambia la contraseña de la cuenta de Supabase (eso hace un ladrón con un token robado).
    const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: { apikey: process.env.SUPABASE_ANON_KEY!, Authorization: `Bearer ${dueno.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: `robada-${hash()}` }),
    });
    expect(r.ok).toBe(true);

    // Antes de la corrección, aquí la API respondía 500 para siempre. Ahora la firma de la wallet basta para recuperarla.
    const otra = await t.entrar(dueno.par);
    expect(otra.id).toBe(dueno.id);
    await t.http().get('/api/yo').set(con(otra)).expect(200);
    // La sesión vieja (la del ladrón) quedó cerrada.
    await t.http().get('/api/yo').set(con(dueno)).expect(401);
  });
});

describe('A7: cuentas suspendidas', () => {
  it('terminan sus pedidos pagados, no empiezan nada nuevo y el árbitro levanta la suspensión', async () => {
    const prov = await t.entrar();
    const { localId, servicioId } = await t.localConServicio(prov);
    const cli = await t.entrar();
    const pagado = await pedidoAceptado(cli, prov, servicioId);
    // Cómo se pagó no importa aquí (las pruebas de pagos lo cubren): el pedido queda pagado.
    await t.prisma.pedido.update({ where: { id: pagado }, data: { estado: 'pagado' } });
    const sinPagar = await pedidoAceptado(cli, prov, servicioId);
    const { contrato } = await t.prisma.pedido.findUniqueOrThrow({ where: { id: sinPagar } });

    await t.app.get(ModeracionService).suspender(cli.id);

    // Lo que ya está en marcha sigue: el chat del pedido pagado.
    await t.http().post(`/api/pedidos/${pagado}/mensajes`).set(con(cli)).send({ texto: 'Sigo atento a la entrega' }).expect(201);
    // Lo nuevo no: ni pagar un pedido ni pedir otro servicio.
    const pago = await t
      .http()
      .post('/api/transacciones/preparar')
      .set(con(cli))
      .send({ tipo: contrato === 'v2' ? 'paso_v2' : 'paso_pedido', pedido_id: sinPagar, accion: 'crear_pedido', direccion: cli.par.publicKey() })
      .expect(403);
    expect(pago.body.mensaje).toMatch(/suspendida/);
    await t.http().post('/api/pedidos').set(con(cli)).send({ servicio_id: servicioId, detalle: 'Otro pedido más' }).expect(403);

    // Solo el equipo levanta la suspensión, y no la propia.
    const equipo = await t.equipo();
    await t.http().post(`/api/arbitro/personas/${cli.id}/reactivar`).set(con(prov)).expect(403);
    await t.http().post(`/api/arbitro/personas/${equipo.id}/reactivar`).set(con(equipo)).expect(403);
    await t.http().post(`/api/arbitro/personas/${cli.id}/reactivar`).set(con(equipo)).expect(200);
    await t.http().post(`/api/arbitro/personas/${cli.id}/reactivar`).set(con(equipo)).expect(409);
    expect((await t.prisma.usuario.findUniqueOrThrow({ where: { id: cli.id } })).suspendido).toBe(false);
    await t.http().post('/api/pedidos').set(con(cli)).send({ servicio_id: servicioId, detalle: 'Ya puedo pedir de nuevo' }).expect(201);

    // Al proveedor suspendido se le apaga el local; al levantar la suspensión vuelve a verse.
    await t.app.get(ModeracionService).suspender(prov.id);
    expect((await t.prisma.local.findUniqueOrThrow({ where: { id: localId } })).activo).toBe(false);
    await t.http().post(`/api/arbitro/personas/${prov.id}/reactivar`).set(con(equipo)).expect(200);
    expect((await t.prisma.local.findUniqueOrThrow({ where: { id: localId } })).activo).toBe(true);
  });
});

describe('M19: el precio pactado de un «Se busca» no es público', () => {
  it('el servicio que nace de una propuesta lo ven el dueño y las partes, no cualquiera', async () => {
    const autor = await t.entrar();
    const prov = await t.entrar();
    await t.http().put('/api/mi-local').set(con(prov)).send({ nombre: 'Local de prueba', barrio: 'creativo' }).expect(200);
    const b = await t
      .http()
      .post('/api/busquedas')
      .set(con(autor))
      .send({ titulo: 'Logo para mi tienda', descripcion: 'Necesito un logo sencillo para una tienda en línea', barrio: 'creativo', categoria: 'diseno-grafico', presupuesto_usdc: '40', fecha_limite: enDias(10) })
      .expect(201);
    const p = await t
      .http()
      .post(`/api/busquedas/${b.body.id}/propuestas`)
      .set(con(prov))
      .send({ monto_usdc: '37', dias_entrega: 5, mensaje: 'Te mando tres bocetos y dos rondas de cambios' })
      .expect(201);
    await t.http().post(`/api/propuestas/${p.body.id}/aceptar`).set(con(autor)).expect(200);
    const servicio = await t.prisma.servicio.findFirstOrThrow({ where: { busqueda_id: b.body.id } });

    const leer = async (token?: string) => (await clienteCon(token).from('servicios').select('id, precio_usdc').eq('id', servicio.id)).data ?? [];
    expect(await leer()).toHaveLength(0);
    const extrano = await t.entrar();
    expect(await leer(extrano.token)).toHaveLength(0);
    expect(await leer(prov.token)).toHaveLength(1);
    expect(await leer(autor.token)).toHaveLength(1);

    // M7: ese servicio tampoco se edita ni se publica en el local.
    await t.http().patch(`/api/servicios/${servicio.id}`).set(con(prov)).send({ activo: true }).expect(409);
  });
});
