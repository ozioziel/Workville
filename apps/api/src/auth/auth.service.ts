import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { AVATARES, datosRed, mensajeInicioSesion, VIGENCIA_DESAFIO_SEG, type MetodoEntrada } from '@cryptoville/shared';
import { randomBytes } from 'node:crypto';
import { CONFIGURACION, type Configuracion } from '../config/configuracion';
import type { Usuario } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SupabaseService } from '../supabase/supabase.service';
import { contrasenaDeWallet, correoDeWallet } from './credenciales';
import { esDireccionValida, verificarFirmaSep53 } from './firma-stellar';

export interface SesionEmitida {
  access_token: string;
  refresh_token: string;
  expires_at: number | null;
  usuario: Usuario;
}

/**
 * Inicio de sesión con wallet:
 * 1. `crearDesafio`: la API arma un mensaje con un código de un solo uso.
 * 2. El usuario lo firma con su wallet (SEP-53).
 * 3. `verificar`: la API comprueba la firma sin conectarse a Stellar y obtiene una sesión
 *    de Supabase Auth para esa wallet. Así RLS y Realtime reconocen al usuario igual en
 *    local y en la nube, sin firmar JWT propios.
 *
 * Cada cuenta tiene una cuenta en Supabase Auth con un correo interno y una contraseña
 * derivada (HMAC con AUTH_PASSWORD_SECRET) que nunca sale del servidor. Las dos salen de la
 * "wallet de la cuenta" (con la que se creó). La persona puede sumar más wallets (tabla `wallets`):
 * entrar con cualquiera de ellas abre la misma cuenta.
 */
@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');

  constructor(
    @Inject(CONFIGURACION) private readonly config: Configuracion,
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
  ) {}

  async crearDesafio(direccion: string): Promise<{ nonce: string; mensaje: string; expira_en: string }> {
    if (!esDireccionValida(direccion)) throw new BadRequestException('La dirección de la wallet no es válida');
    const nonce = randomBytes(16).toString('hex');
    const expira = new Date(Date.now() + VIGENCIA_DESAFIO_SEG * 1000);
    const mensaje = mensajeInicioSesion({
      direccion,
      nonce,
      dominio: this.config.publicHost,
      emitido: new Date().toISOString(),
      // La red va en el mensaje: una firma de testnet no sirve en mainnet.
      red: datosRed(this.config.stellar.red).label,
    });
    await this.prisma.desafioLogin.create({ data: { nonce, direccion, mensaje, expira_en: expira } });
    // Limpieza de desafíos viejos.
    await this.prisma.desafioLogin.deleteMany({ where: { expira_en: { lt: new Date(Date.now() - 3_600_000) } } });
    return { nonce, mensaje, expira_en: expira.toISOString() };
  }

  async verificar(direccion: string, nonce: string, firma: string, metodo: MetodoEntrada = 'wallet'): Promise<SesionEmitida> {
    const desafio = await this.prisma.desafioLogin.findUnique({ where: { nonce } });
    if (!desafio || desafio.direccion !== direccion || desafio.expira_en < new Date() || desafio.proposito !== 'entrar') {
      throw new UnauthorizedException('El código de inicio de sesión no es válido o ya venció; vuelve a intentarlo');
    }
    // Se marca como usado de forma atómica: un desafío sirve una sola vez.
    const marcado = await this.prisma.desafioLogin.updateMany({
      where: { nonce, usado: false },
      data: { usado: true },
    });
    if (marcado.count !== 1) throw new UnauthorizedException('Ese código ya se usó; vuelve a intentarlo');

    if (!verificarFirmaSep53(direccion, desafio.mensaje, firma)) {
      throw new UnauthorizedException('La firma no corresponde a esa wallet');
    }
    if (metodo === 'llave-prueba' && this.config.stellar.red === 'mainnet') {
      throw new UnauthorizedException('En mainnet no se entra con llaves de prueba');
    }
    // ¿Es una wallet que ya está en una cuenta? Entonces se abre esa cuenta.
    const vinculada = await this.prisma.wallet.findUnique({ where: { direccion }, include: { usuario: true } });
    if (vinculada) return this.emitirSesion(vinculada.usuario.direccion, metodo);
    return this.emitirSesion(direccion, metodo);
  }

  /**
   * Obtiene (o crea) la cuenta de Supabase Auth de la wallet de la cuenta y devuelve una sesión.
   * Si la cuenta es nueva, su wallet queda como "de la cuenta" y "para cobrar".
   */
  /** Id de la cuenta de Supabase Auth de una wallet, si ya existe (por la fila de `usuarios` o por su correo). */
  private async idDeCuenta(direccion: string, correo: string): Promise<string | null> {
    const usuario = await this.prisma.usuario.findUnique({ where: { direccion }, select: { id: true } });
    if (usuario) return usuario.id;
    try {
      const filas = await this.prisma.$queryRaw<{ id: string }[]>`select id::text as id from auth.users where lower(email) = lower(${correo}) limit 1`;
      return filas[0]?.id ?? null;
    } catch (e) {
      this.log.warn(`No se pudo buscar la cuenta de ${direccion} en auth.users: ${String(e)}`);
      return null;
    }
  }

  async emitirSesion(direccion: string, metodo: MetodoEntrada = 'wallet'): Promise<SesionEmitida> {
    const credenciales = { email: this.correoDe(direccion), password: this.contrasenaDe(direccion) };
    const cliente = this.supabase.publico();

    let inicio = await cliente.auth.signInWithPassword(credenciales);
    let restablecida = false;
    if (inicio.error) {
      // La firma de la wallet ya se verificó. Si la cuenta existe pero su contraseña no es la derivada (alguien con una
      // sesión robada pudo cambiarla con updateUser y dejar afuera a la persona), se vuelve a fijar. Si no existe, se crea.
      const id = await this.idDeCuenta(direccion, credenciales.email);
      const r = id
        ? await this.supabase.admin.auth.admin.updateUserById(id, { email: credenciales.email, password: credenciales.password, email_confirm: true })
        : await this.supabase.admin.auth.admin.createUser({ ...credenciales, email_confirm: true, app_metadata: { direccion } });
      if (r.error) {
        this.log.error(`No se pudo ${id ? 'restablecer' : 'crear'} la cuenta de ${direccion}: ${r.error.message}`);
        throw new InternalServerErrorException('No se pudo crear tu cuenta, intenta de nuevo');
      }
      restablecida = Boolean(id);
      inicio = await cliente.auth.signInWithPassword(credenciales);
    }
    if (inicio.error || !inicio.data.session) {
      this.log.error(`No se pudo iniciar sesión para ${direccion}: ${inicio.error?.message}`);
      throw new InternalServerErrorException('No se pudo iniciar tu sesión, intenta de nuevo');
    }
    if (restablecida) {
      // Las sesiones que quedaron abiertas con la contraseña cambiada se cierran: solo sigue la de quien firmó.
      this.log.warn(`Se restableció el acceso de ${direccion}: su contraseña no era la derivada`);
      const { error } = await this.supabase.admin.auth.admin.signOut(inicio.data.session.access_token, 'others');
      if (error) this.log.warn(`No se pudieron cerrar las otras sesiones de ${direccion}: ${error.message}`);
    }

    const { session, user } = inicio.data;
    const usuario = await this.prisma.usuario.upsert({
      where: { id: user.id },
      update: {},
      create: { id: user.id, direccion, nombre: `Vecino ${direccion.slice(-4)}`, avatar: avatarPorDefecto(direccion) },
    });
    // Toda cuenta tiene su wallet en la tabla `wallets` (las anteriores a las wallets múltiples, también).
    await this.prisma.wallet.upsert({
      where: { direccion: usuario.direccion },
      update: {},
      create: { usuario_id: usuario.id, direccion: usuario.direccion, metodo, de_la_cuenta: true, para_cobrar: true },
    });
    return {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at ?? null,
      usuario,
    };
  }

  correoDe(direccion: string): string {
    return correoDeWallet(direccion, this.config.auth.dominioCorreo);
  }

  private contrasenaDe(direccion: string): string {
    return contrasenaDeWallet(direccion, this.config.auth.secretoContrasenas);
  }
}

function avatarPorDefecto(direccion: string): number {
  let suma = 0;
  for (const c of direccion) suma = (suma + c.charCodeAt(0)) % 997;
  return AVATARES[suma % AVATARES.length];
}
