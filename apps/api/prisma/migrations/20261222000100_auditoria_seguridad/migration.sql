-- Correcciones de la auditoría de diciembre de 2026 (docs/propuestas/auditoria-2026-12.md, privado).

-- ---------------------------------------------------------------
-- A4. Un archivo es una sola prueba.
-- Si el mismo archivo se registraba dos veces (una para la entrega y otra para la disputa), quitar una copia borraba el
-- archivo de la otra, aunque estuviera sellada. Si ya hubiera filas repetidas, el índice no se crea (la migración no
-- falla) y queda un aviso en el registro: hay que revisarlas a mano.
-- ---------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "pruebas" WHERE "ruta" IS NOT NULL GROUP BY "ruta" HAVING count(*) > 1) THEN
    RAISE NOTICE 'Hay pruebas con el mismo archivo: no se crea pruebas_ruta_unica. Revisarlas a mano.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "pruebas_ruta_unica" ON "pruebas" ("ruta") WHERE "ruta" IS NOT NULL;
  END IF;
END $$;

-- ---------------------------------------------------------------
-- M19. El precio pactado de un «Se busca» deja de ser público.
-- Al aceptar una propuesta nace un servicio inactivo con el precio acordado y su busqueda_id. Antes cualquiera (también
-- sin sesión) lo leía. Ahora lo ven el dueño del local y quien puede ver un pedido de ese servicio (las partes y el
-- árbitro, por la RLS de pedidos). Los demás servicios siguen públicos.
-- ---------------------------------------------------------------
DROP POLICY IF EXISTS "lectura publica" ON "servicios";
CREATE POLICY "lectura publica" ON "servicios" FOR SELECT TO anon, authenticated USING (
  "busqueda_id" IS NULL
  OR EXISTS (SELECT 1 FROM public.locales l WHERE l.id = "servicios"."local_id" AND l.usuario_id = auth.uid())
  OR EXISTS (SELECT 1 FROM public.pedidos p WHERE p.servicio_id = "servicios"."id")
);
