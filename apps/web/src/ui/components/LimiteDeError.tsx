import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Si un componente falla al dibujarse, React desmonta toda la app y queda la pantalla en blanco.
 * Este límite atrapa el error y muestra un aviso con «Reintentar» (y «Recargar» si es toda la app).
 * Usa solo clases que ya existen (caja, boton, pantalla-error): no es un diseño nuevo.
 */
export class LimiteDeError extends Component<{ children: ReactNode; pantallaCompleta?: boolean; alReintentar?: () => void }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Error en la interfaz:', error, info.componentStack);
  }

  private reintentar = () => {
    this.setState({ error: null });
    this.props.alReintentar?.();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const mensaje = esVersionVieja(error)
      ? 'Hay una versión nueva de WorkVille. Recarga la página para seguir.'
      : 'Algo falló al mostrar esta parte de WorkVille. Tu dinero y tus pedidos no se tocaron.';
    const botones = (
      <div className="fila">
        {!esVersionVieja(error) && (
          <button type="button" className="boton" onClick={this.reintentar}>
            Reintentar
          </button>
        )}
        <button type="button" className="boton boton-primario" onClick={() => location.reload()}>
          Recargar la página
        </button>
      </div>
    );
    if (this.props.pantallaCompleta) {
      return (
        <div className="pantalla-error" role="alert">
          <div className="pantalla-tarjeta">
            <h1>WorkVille</h1>
            <p>{mensaje}</p>
            {botones}
          </div>
        </div>
      );
    }
    return (
      <div className="caja caja-peligro" role="alert">
        <p>{mensaje}</p>
        {botones}
      </div>
    );
  }
}

/** Después de un despliegue, los archivos viejos de la página ya no existen: cargar uno falla con este error. */
export function esVersionVieja(error: unknown): boolean {
  const texto = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk .* failed|error loading dynamically/i.test(texto);
}
