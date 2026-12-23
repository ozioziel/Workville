// Pruebas sin red ni base de datos de las correcciones de la auditoría de diciembre de 2026.
import { esServicioPush } from '../src/notificaciones/notificaciones.module';
import { esCursorFueraDeRango } from '../src/sincronizacion/sincronizador.service';

describe('notificaciones push: solo servicios conocidos (M14)', () => {
  it('acepta los servidores de push de los navegadores', () => {
    expect(esServicioPush('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(esServicioPush('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(esServicioPush('https://web.push.apple.com/QGk')).toBe(true);
    expect(esServicioPush('https://wns2-par02p.notify.windows.com/w/?token=abc')).toBe(true);
  });

  it('rechaza cualquier otra dirección', () => {
    expect(esServicioPush('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(esServicioPush('https://localhost/x')).toBe(false);
    expect(esServicioPush('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(esServicioPush('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false);
    expect(esServicioPush('https://fcm.googleapis.com.atacante.com/x')).toBe(false);
    expect(esServicioPush('https://atacantepush.apple.com/x')).toBe(false);
    expect(esServicioPush('no es una url')).toBe(false);
  });
});

describe('sincronizador: cuándo se salta al último ledger (A5)', () => {
  it('solo si el cursor quedó fuera de lo que guarda el RPC', () => {
    expect(esCursorFueraDeRango(new Error('startLedger must be within the ledger range: 100 - 200'))).toBe(true);
    expect(esCursorFueraDeRango(new Error('cursor is older than the oldest ledger'))).toBe(true);
  });

  it('un error de red no mueve el cursor', () => {
    expect(esCursorFueraDeRango(new Error('fetch failed'))).toBe(false);
    expect(esCursorFueraDeRango(new Error('Request failed with status code 503'))).toBe(false);
    expect(esCursorFueraDeRango(new Error('429 Too Many Requests'))).toBe(false);
  });
});
