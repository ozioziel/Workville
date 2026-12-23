import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { LimiteDeError } from './ui/components/LimiteDeError';
import { normalizarRutaActual } from './lib/rutas';
import './styles.css';

normalizarRutaActual();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Último recurso: si algo falla fuera de un panel, se ve un aviso en vez de la pantalla en blanco. */}
    <LimiteDeError pantallaCompleta>
      <App />
    </LimiteDeError>
  </StrictMode>,
);
