import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import * as schema from '../../db/schema';

/** Recepciones, traslados, remisiones, cargas y alistamiento de producto. */
export function registrarRutasOperaciones(
  app: any,
  db: any,
  helpers: {
    ApiError: new (status: number, message: string) => Error;
    httpError: (res: any, error: any) => any;
    registrarPesoPunto: (opts: any) => Promise<void>;
    calcularImpactoDesperdicio: (producto: string, cantidad: number) => Promise<number>;
    nextRemisionConsecutivo: () => string;
    requirePermission: (...args: any[]) => any;
    logAudit?: (...args: any[]) => Promise<void>;
  },
) {
  const { ApiError, httpError, registrarPesoPunto, nextRemisionConsecutivo, requirePermission, logAudit } = helpers;
  const { inventario, movimientosInventario, traslados, recepciones, bodega_recepcion_borradores, etiquetas, guias_remision, traza_etiqueta, camiones } = schema;

  // El borrador guarda solo el avance de captura. No mueve stock ni cambia el
  // estado de la guía; eso ocurre únicamente al confirmar la recepción normal.
  app.get('/api/operaciones/recepciones/borradores', requirePermission('recepciones', 'view'), async (_req, res) => {
    try {
      const usuario = (_req as any).usuario;
      const roles = Array.isArray(usuario?.roles) ? usuario.roles : [usuario?.role].filter(Boolean);
      if (roles.includes('Bodeguero') && !roles.includes('Admin')) return res.status(403).json({ error: 'Los borradores de conciliación son de uso administrativo.' });
      const rows = await db.query.bodega_recepcion_borradores.findMany();
      res.json(rows.map((row: any) => ({
        id: row.id, tipo: row.tipo,
        referencias: JSON.parse(row.referenciasJson || '[]'),
        datos: JSON.parse(row.datosJson || '{}'),
        iniciadoPor: row.iniciadoPor, iniciadoEn: row.iniciadoEn, actualizadoEn: row.actualizadoEn,
      })));
    } catch (error: any) { httpError(res, error); }
  });

  app.post('/api/operaciones/recepciones/borradores', requirePermission('recepciones', 'create'), async (req, res) => {
    try {
      const { id, tipo, referencias, datos } = req.body || {};
      const usuario = (req as any).usuario;
      const usuarioId = String(usuario?.id || '');
      const roles = Array.isArray(usuario?.roles) ? usuario.roles : [usuario?.role].filter(Boolean);
      const esAdmin = roles.includes('Admin');
      if (!usuarioId) return res.status(401).json({ error: 'La sesión no identifica a quien guarda el avance.' });
      if (typeof id !== 'string' || !id || !['traslado', 'remision'].includes(tipo) || !Array.isArray(referencias) || !referencias.length) {
        return res.status(400).json({ error: 'Datos de borrador de recepción inválidos.' });
      }
      const now = new Date().toISOString();
      const previo = await db.query.bodega_recepcion_borradores.findFirst({ where: eq(bodega_recepcion_borradores.id, id) });
      if (previo && !esAdmin && String(previo.iniciadoPor || '') !== usuarioId) return res.status(403).json({ error: 'Este avance fue iniciado por otra persona.' });
      const row = {
        id, tipo, referenciasJson: JSON.stringify(referencias), datosJson: JSON.stringify(datos || {}),
        iniciadoPor: previo?.iniciadoPor || usuarioId,
        iniciadoEn: previo?.iniciadoEn || now, actualizadoEn: now,
      };
      if (previo) await db.update(bodega_recepcion_borradores).set(row).where(eq(bodega_recepcion_borradores.id, id));
      else await db.insert(bodega_recepcion_borradores).values(row);
      res.json({ success: true, ...row, referencias, datos: datos || {} });
    } catch (error: any) { httpError(res, error); }
  });

  app.delete('/api/operaciones/recepciones/borradores/:id', requirePermission('recepciones', 'create'), async (req, res) => {
    try {
      const usuario = (req as any).usuario;
      const usuarioId = String(usuario?.id || '');
      const roles = Array.isArray(usuario?.roles) ? usuario.roles : [usuario?.role].filter(Boolean);
      if (!usuarioId) return res.status(401).json({ error: 'La sesión no identifica a quien elimina el avance.' });
      const previo = await db.query.bodega_recepcion_borradores.findFirst({ where: eq(bodega_recepcion_borradores.id, String(req.params.id)) });
      if (previo && !roles.includes('Admin') && String(previo.iniciadoPor || '') !== usuarioId) return res.status(403).json({ error: 'Este avance fue iniciado por otra persona.' });
      await db.delete(bodega_recepcion_borradores).where(eq(bodega_recepcion_borradores.id, String(req.params.id)));
      res.json({ success: true });
    } catch (error: any) { httpError(res, error); }
  });
  app.post("/api/operaciones/traslado", requirePermission(['traslados', 'carga_camion'], 'create'), async (req, res) => {
    try {
      const { granjaId, producto, cantidad, cantidadKg, vehiculo, camionId } = req.body;
      const actorId = String(req.usuario?.id || '');
      const actorNombre = String(req.usuario?.name || req.usuario?.email || actorId);
      if (!actorId) return res.status(401).json({ error: 'La sesión no identifica al responsable del traslado.' });
      const lineasRaw = Array.isArray(req.body?.lineas)
        ? req.body.lineas
        : [{ producto, cantidad: cantidadKg ?? cantidad, unidad: cantidadKg != null ? 'kg' : req.body?.unidad || 'cartones' }];
      const lineas = lineasRaw.map((linea: any) => ({
        producto: String(linea?.producto || '').trim(),
        cantidad: Number(linea?.cantidadKg ?? linea?.cantidad),
        unidad: String(linea?.unidad || (linea?.cantidadKg != null ? 'kg' : 'cartones')),
        lote: linea?.lote ? String(linea.lote) : null,
      }));
      const cargaId = String(req.body?.cargaId || crypto.randomUUID());
      if (!granjaId || !lineas.length || lineas.some((linea: any) => !linea.producto || !Number.isFinite(linea.cantidad) || linea.cantidad <= 0)) {
        return res.status(400).json({ error: 'Granja, productos y cantidades válidas son requeridos.' });
      }
      if (new Set(lineas.map((linea: any) => linea.producto)).size !== lineas.length) {
        return res.status(400).json({ error: 'Cada producto debe aparecer una sola vez en la carga.' });
      }
      if (lineas.some((linea: any) => linea.unidad !== 'kg' && !Number.isInteger(linea.cantidad))) {
        return res.status(400).json({ error: 'Las cantidades deben ser enteras para unidades distintas de kg.' });
      }

      const resultadoTraslado = await db.transaction(async (tx: any) => {
        const granja = await tx.query.granjas.findFirst({ where: eq(schema.granjas.id, String(granjaId)) });
        if (!granja) throw new ApiError(404, 'La granja seleccionada no existe.');
        const existentes = await tx.query.traslados.findMany({ where: eq(traslados.cargaId, cargaId) });
        if (existentes.length) {
          if (existentes.length !== lineas.length) return { conflicto: true as const };
          const movimientosPrevios = await tx.query.movimientosInventario.findMany({
            where: and(inArray(movimientosInventario.referencia_id, existentes.map((item: any) => item.id)), eq(movimientosInventario.tipo, 'Traslado')),
          });
          for (const linea of lineas) {
            const movimientoPrevio = movimientosPrevios.find((item: any) => item.producto === linea.producto);
            const trasladoPrevio = movimientoPrevio && existentes.find((item: any) => item.id === movimientoPrevio.referencia_id);
            if (!movimientoPrevio || !trasladoPrevio || trasladoPrevio.granjaOrigenId !== String(granjaId)
              || Number(movimientoPrevio.cantidad) !== linea.cantidad || (movimientoPrevio.unidad || 'cartones') !== linea.unidad) return { conflicto: true as const };
          }
          return { duplicada: true as const, cargaId, traslados: existentes.map((item: any) => ({ trasladoId: item.id })) };
        }

        const camion = camionId ? await tx.query.camiones.findFirst({ where: eq(camiones.id, String(camionId)) }) : null;
        if (camionId && !camion) throw new ApiError(404, 'El camión seleccionado no existe.');
        const vehiculoFinal = vehiculo || camion?.nombre || null;
        const responsableTransporte = String(req.body?.responsable || '').trim() || 'Pendiente';
        const fechaSalida = new Date().toISOString();
        const trasladosNuevos: Array<{ trasladoId: string; producto: string; cantidad: number; unidad: string }> = [];

        // Prevalidar y mutar en la misma transacción: una carga de varios
        // productos se registra completa o no descuenta nada de la granja.
        const stockPorLinea: any[] = [];
        for (const linea of lineas) {
          const stocks = await tx.query.inventario.findMany({ where: and(eq(inventario.producto, linea.producto), eq(inventario.ubicacion, 'Granja')) });
          const unidadMovimiento = linea.unidad === 'origen'
            ? (stocks.length === 1 ? String(stocks[0].unidad) : '')
            : linea.unidad;
          const stockGranja = stocks.find((item: any) => item.unidad === unidadMovimiento);
          if (!stockGranja || !unidadMovimiento) throw new ApiError(409, `No se pudo identificar una unidad de inventario única para ${linea.producto}.`);
          if (Number(stockGranja.cantidad) < linea.cantidad) throw new ApiError(409, `Stock insuficiente de ${linea.producto} en la granja seleccionada.`);
          stockPorLinea.push({ ...linea, unidad: unidadMovimiento, stock: stockGranja });
        }

        for (const linea of stockPorLinea) {
          const trasladoId = crypto.randomUUID();
          await tx.insert(traslados).values({
            id: trasladoId, cargaId, vehiculo: vehiculoFinal, camionId: camionId || null,
            creadoPorId: actorId, granjaOrigenId: String(granjaId), bodegaDestinoId: 'Bodega Central',
            fechaSalida, responsableEntrega: actorNombre, responsableTransporte, estado: 'Pendiente',
          });
          const stockDescontado = await tx.update(inventario)
            .set({ cantidad: Number(linea.stock.cantidad) - linea.cantidad, ultima_actualizacion: fechaSalida })
            .where(and(eq(inventario.id, linea.stock.id), eq(inventario.cantidad, Number(linea.stock.cantidad))))
            .returning({ id: inventario.id });
          if (!stockDescontado.length) throw new ApiError(409, `El inventario de ${linea.producto} cambió durante el despacho. Actualice los datos y vuelva a intentarlo.`);
          await tx.insert(movimientosInventario).values({
            id: crypto.randomUUID(), producto: linea.producto, cantidad: linea.cantidad, unidad: linea.unidad,
            tipo: 'Traslado', origen: `Granja:${String(granja.nombre)}`, destino: 'Bodega Central', fecha: fechaSalida,
            referencia_id: trasladoId, registradoPor: actorId, lote: linea.lote || linea.stock.lote || null,
          });
          trasladosNuevos.push({ trasladoId, producto: linea.producto, cantidad: linea.cantidad, unidad: linea.unidad });
        }
        return { duplicada: false as const, cargaId, camionId: camionId || null, granjaNombre: String(granja.nombre), traslados: trasladosNuevos };
      });

      if ('conflicto' in resultadoTraslado && resultadoTraslado.conflicto) {
        return res.status(409).json({ error: 'Esta referencia de carga ya existe con otro detalle. No se modificó el inventario.' });
      }
      if (resultadoTraslado.duplicada) {
        return res.status(200).json({ success: true, duplicada: true, cargaId, traslados: resultadoTraslado.traslados, message: 'Esta carga ya estaba registrada; no se volvió a descontar inventario.' });
      }
      for (const item of resultadoTraslado.traslados) await logAudit?.(actorId, 'Crear', 'Traslado', item.trasladoId, null, {
        cargaId, granjaId: String(granjaId), granjaNombre: resultadoTraslado.granjaNombre, camionId: resultadoTraslado.camionId,
        ...item, estado: 'Pendiente de confirmación de transporte',
      });
      res.status(201).json({ success: true, duplicada: false, cargaId, traslados: resultadoTraslado.traslados,
        ...(resultadoTraslado.traslados.length === 1 ? { trasladoId: resultadoTraslado.traslados[0].trasladoId } : {}),
        message: 'Carga registrada. Pendiente de confirmación del transporte.' });
    } catch (error: any) {
      httpError(res, error);
    }
  });

  app.get("/api/operaciones/traslados", requirePermission(['traslados', 'inventario_bodega'], 'view'), async (req, res) => {
    try {
      const data = await db.query.traslados.findMany();
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Vista compacta de recepción para el teléfono del bodeguero. Solo entrega
  // traslados pendientes y las recepciones recientes; evita descargar todo el
  // kardex, usuarios, etiquetas y movimientos que esta pantalla no necesita.
  app.get('/api/operaciones/recepciones/movil', requirePermission('recepciones', 'view'), async (req, res) => {
    try {
      const usuario = req.usuario;
      const roles = Array.isArray(usuario?.roles) ? usuario.roles : [usuario?.role].filter(Boolean);
      const ocultarComparacion = roles.includes('Bodeguero') && !roles.includes('Admin');
      const tamanoPaginaRecientes = 40;
      const offsetSolicitado = Number(req.query?.offset);
      const offsetRecientes = Number.isFinite(offsetSolicitado)
        ? Math.min(100000, Math.max(0, Math.floor(offsetSolicitado)))
        : 0;
      const pendientesIniciales = await db.query.traslados.findMany({
        where: eq(traslados.estado, 'EnTransito'),
        orderBy: desc(traslados.fechaSalida),
      });
      const paginaRecibos = await db.query.recepciones.findMany({
        orderBy: [desc(recepciones.fechaRecepcion), desc(recepciones.id)],
        limit: tamanoPaginaRecientes + 1,
        offset: offsetRecientes,
      });
      const hayMasRecientes = paginaRecibos.length > tamanoPaginaRecientes;
      const recibosRecientes = paginaRecibos.slice(0, tamanoPaginaRecientes);
      const cargaIdsActivas: string[] = Array.from(new Set<string>(pendientesIniciales.map((t: any) => String(t.cargaId || t.id)).filter(Boolean)));
      const trasladosRelacionados = cargaIdsActivas.length
        ? await db.query.traslados.findMany({ where: inArray(traslados.cargaId, cargaIdsActivas) })
        : [];
      const trasladosRecientes = recibosRecientes.length
        ? await db.query.traslados.findMany({ where: inArray(traslados.id, recibosRecientes.map((r: any) => String(r.trasladoId)).filter(Boolean)) })
        : [];
      const trasladosPorId = new Map<string, any>();
      [...pendientesIniciales, ...trasladosRelacionados, ...trasladosRecientes].forEach((t: any) => trasladosPorId.set(String(t.id), t));
      const trasladosContexto = Array.from(trasladosPorId.values());
      const idsTraslado = trasladosContexto.map((t: any) => String(t.id));
      const [movimientos, todasRecepciones, granjasContexto] = idsTraslado.length
        ? await Promise.all([
            db.query.movimientosInventario.findMany({
              where: and(
                inArray(movimientosInventario.referencia_id, idsTraslado),
                inArray(movimientosInventario.tipo, ['Traslado', 'Corrección Unidad Traslado']),
              ),
            }),
            db.query.recepciones.findMany({ where: inArray(recepciones.trasladoId, idsTraslado) }),
            (() => {
              const granjaIds = Array.from(new Set(trasladosContexto.map((t: any) => String(t.granjaOrigenId || '')).filter(Boolean)));
              return granjaIds.length ? db.query.granjas.findMany({ where: inArray(schema.granjas.id, granjaIds) }) : Promise.resolve([]);
            })(),
          ])
        : [[], [], []];

      const movimientoOriginal = new Map<string, any>();
      const correccionPorTraslado = new Map<string, any>();
      (movimientos as any[]).forEach(m => {
        if (!m.referencia_id) return;
        if (m.tipo === 'Traslado') movimientoOriginal.set(String(m.referencia_id), m);
        if (m.tipo === 'Corrección Unidad Traslado') correccionPorTraslado.set(String(m.referencia_id), m);
      });
      const recepcionPorTraslado = new Map<string, any>((todasRecepciones as any[])
        .filter(r => r.trasladoId)
        .map(r => [String(r.trasladoId), r]));
      const nombreGranja = new Map<string, string>((granjasContexto as any[]).map(g => [String(g.id), String(g.nombre)]));
      const aItem = (t: any) => {
        const id = String(t.id);
        const original = movimientoOriginal.get(id);
        const correccion = correccionPorTraslado.get(id);
        const movimiento = correccion || original;
        const recibida = recepcionPorTraslado.get(id);
        const unidad = String(movimiento?.unidad || 'cartones');
        const cantidadRecibida = recibida
          ? Number(unidad === 'kg' ? recibida.cantidadKgRecibida ?? recibida.cantidadRecibida : recibida.cantidadRecibida)
          : null;
        return {
          ...t,
          ...(ocultarComparacion && recibida ? { estado: 'Recibido' } : {}),
          producto: String(original?.producto || movimiento?.producto || 'Producto'),
          unidad,
          nombreGranja: nombreGranja.get(String(t.granjaOrigenId || '')) || 'Granja',
          recibida: Boolean(recibida),
          recepcionId: recibida?.id || null,
          cantidadRecibida,
          fechaRecepcion: recibida?.fechaRecepcion || null,
          responsableRecepcion: recibida?.responsableRecepcion || null,
        };
      };

      const agruparCargas = (items: any[]) => {
        const grupos = new Map<string, any>();
        for (const item of items) {
          const cargaId = String(item.cargaId || item.id);
          if (!grupos.has(cargaId)) grupos.set(cargaId, {
            cargaId,
            granjaId: item.granjaOrigenId,
            nombreGranja: item.nombreGranja,
            vehiculo: item.vehiculo || '',
            fechaSalida: item.fechaSalida,
            responsableEntrega: item.responsableEntrega || '',
            items: [],
          });
          grupos.get(cargaId).items.push(item);
        }
        return Array.from(grupos.values()).map(carga => ({
          ...carga,
          items: carga.items.sort((a: any, b: any) => String(a.producto).localeCompare(String(b.producto), 'es')),
        }));
      };

      const itemsPendientes = trasladosContexto
        .filter((t: any) => cargaIdsActivas.includes(String(t.cargaId || t.id)))
        .filter((t: any) => String(t.estado) === 'EnTransito')
        .map(aItem);
      const recibosContexto = (recibosRecientes as any[]).map(recibo => {
        const traslado = trasladosPorId.get(String(recibo.trasladoId));
        if (!traslado) return null;
        return aItem(traslado);
      }).filter(Boolean);
      const fechaMasReciente = (carga: any) => Math.max(0, ...carga.items.map((item: any) => {
        const fecha = new Date(item.fechaRecepcion || '').getTime();
        return Number.isFinite(fecha) ? fecha : 0;
      }));
      return res.json({
        pendientes: agruparCargas(itemsPendientes).filter(c => c.items.some((i: any) => !i.recibida)),
        recientes: agruparCargas(recibosContexto).map(c => ({
          ...c,
          items: c.items.filter((i: any) => i.recibida),
        })).filter(c => c.items.length > 0).sort((a: any, b: any) => fechaMasReciente(b) - fechaMasReciente(a)),
        hayMasRecientes,
        siguienteOffset: offsetRecientes + recibosRecientes.length,
      });
    } catch (error: any) {
      return httpError(res, error);
    }
  });

  // Corrección explícita de traslados históricos de huevo capturados en cartones.
  // Conserva el movimiento original: el nuevo registro documenta el peso real
  // confirmado por báscula y no aplica una conversión estimada ni ajusta stock.
  app.post("/api/operaciones/traslados/:id/corregir-peso-kg", requirePermission('inventario_bodega', 'create'), async (req, res) => {
    try {
      const actor = (req as any).usuario;
      if (!(actor?.roles || [actor?.role]).includes('Admin')) return res.status(403).json({ error: 'Solo Administración puede corregir el peso de un traslado histórico.' });
      const trasladoId = String(req.params.id);
      const pesoKg = Number(req.body?.pesoKg);
      const motivo = String(req.body?.motivo || '').trim();
      if (!Number.isFinite(pesoKg) || pesoKg <= 0) return res.status(400).json({ error: 'Ingrese el peso real confirmado en báscula, mayor que cero kg.' });
      if (motivo.length < 8) return res.status(400).json({ error: 'Explique la corrección con al menos 8 caracteres.' });

      const resultado = await db.transaction(async (tx: any) => {
        const traslado = await tx.query.traslados.findFirst({ where: eq(traslados.id, trasladoId) });
        if (!traslado) throw new ApiError(404, 'No se encontró el traslado.');
        if (!['Pendiente', 'EnTransito'].includes(String(traslado.estado))) throw new ApiError(409, 'Solo se puede corregir un traslado pendiente o en tránsito, antes de recibirlo.');
        const original = await tx.query.movimientosInventario.findFirst({
          where: and(eq(movimientosInventario.referencia_id, trasladoId), eq(movimientosInventario.tipo, 'Traslado'))
        });
        if (!original || !/huevo/i.test(String(original.producto)) || String(original.unidad || '').toLowerCase() === 'kg') {
          throw new ApiError(409, 'El traslado no es un traslado histórico de huevo en cartones.');
        }
        const correccionExistente = await tx.query.movimientosInventario.findFirst({
          where: and(eq(movimientosInventario.referencia_id, trasladoId), eq(movimientosInventario.tipo, 'Corrección Unidad Traslado'))
        });
        if (correccionExistente) throw new ApiError(409, 'Este traslado ya tiene una corrección de peso. Solicite una revisión administrativa para cambiarla.');

        const ahora = new Date().toISOString();
        const correccionId = crypto.randomUUID();
        await tx.insert(movimientosInventario).values({
          id: correccionId, producto: original.producto, cantidad: pesoKg, unidad: 'kg',
          tipo: 'Corrección Unidad Traslado', origen: original.origen, destino: original.destino,
          fecha: ahora, referencia_id: trasladoId, registradoPor: actor.id ? String(actor.id) : null, lote: original.lote || null
        });
        return {
          trasladoId, correccionId, producto: original.producto,
          original: { cantidad: original.cantidad, unidad: original.unidad || 'cartones' },
          corregido: { cantidad: pesoKg, unidad: 'kg' }, motivo, fecha: ahora,
          inventarioAjustado: false
        };
      });
      if (logAudit) await logAudit(actor.id, 'CorregirPesoTraslado', 'Traslado', trasladoId, resultado.original, resultado, motivo);
      return res.status(201).json({ success: true, ...resultado, message: `Peso real registrado: ${pesoKg} kg. El movimiento original permanece intacto.` });
    } catch (error: any) {
      return httpError(res, error);
    }
  });

  // Convierte una remisión histórica de huevo en empaques a kg reales medidos.
  // Actualiza el saldo en tránsito en la misma transacción para conservar la custodia.
  app.post("/api/operaciones/remisiones/:id/corregir-peso-kg", requirePermission('inventario_bodega', 'create'), async (req, res) => {
    try {
      const actor = (req as any).usuario;
      if (!(actor?.roles || [actor?.role]).includes('Admin')) return res.status(403).json({ error: 'Solo Administración puede corregir el peso de una remisión histórica.' });
      const guiaId = String(req.params.id);
      const pesoKg = Number(req.body?.pesoKg);
      const motivo = String(req.body?.motivo || '').trim();
      if (!Number.isFinite(pesoKg) || pesoKg <= 0) return res.status(400).json({ error: 'Ingrese el peso real confirmado en báscula, mayor que cero kg.' });
      if (motivo.length < 8) return res.status(400).json({ error: 'Explique la corrección con al menos 8 caracteres.' });

      const resultado = await db.transaction(async (tx: any) => {
        const guia = await tx.query.guias_remision.findFirst({ where: eq(guias_remision.id, guiaId) });
        if (!guia) throw new ApiError(404, 'No se encontró la remisión.');
        if (guia.estado !== 'EnTransito') throw new ApiError(409, 'Solo se puede corregir una remisión que siga en tránsito.');
        if (!/huevo/i.test(String(guia.producto)) || String(guia.unidad || 'cartones') === 'kg') throw new ApiError(409, 'La remisión no es un registro histórico de huevo en empaques.');

        const cantidadEmpaques = Number(guia.cartonesEsperados || 0);
        const saldoEmpaques = await tx.query.inventario.findFirst({ where: and(
          eq(inventario.producto, guia.producto), eq(inventario.ubicacion, 'EnTransito'), eq(inventario.unidad, 'cartones')
        ) });
        if (!saldoEmpaques || Number(saldoEmpaques.cantidad) < cantidadEmpaques) throw new ApiError(409, 'El saldo histórico en tránsito no alcanza para convertir esta remisión. Solicite una conciliación de inventario.');

        const ahora = new Date().toISOString();
        const saldoRestante = Number(saldoEmpaques.cantidad) - cantidadEmpaques;
        if (saldoRestante <= 0) await tx.delete(inventario).where(eq(inventario.id, saldoEmpaques.id));
        else await tx.update(inventario).set({ cantidad: saldoRestante, ultima_actualizacion: ahora }).where(eq(inventario.id, saldoEmpaques.id));

        const saldoKg = await tx.query.inventario.findFirst({ where: and(
          eq(inventario.producto, guia.producto), eq(inventario.ubicacion, 'EnTransito'), eq(inventario.unidad, 'kg')
        ) });
        if (saldoKg) await tx.update(inventario).set({ cantidad: Number(saldoKg.cantidad) + pesoKg, ultima_actualizacion: ahora }).where(eq(inventario.id, saldoKg.id));
        else await tx.insert(inventario).values({ id: crypto.randomUUID(), producto: guia.producto, cantidad: pesoKg, unidad: 'kg', ubicacion: 'EnTransito', ultima_actualizacion: ahora });

        await tx.update(guias_remision).set({ unidad: 'kg', cantidadKgEsperada: pesoKg, cartonesEsperados: 0 }).where(eq(guias_remision.id, guiaId));
        const correccionId = crypto.randomUUID();
        await tx.insert(movimientosInventario).values({
          id: correccionId, producto: guia.producto, cantidad: pesoKg, unidad: 'kg',
          tipo: 'Corrección Unidad Remisión', origen: 'EnTransito', destino: 'EnTransito', fecha: ahora, referencia_id: guiaId, lote: guia.lote || null,
        });
        return { guiaId, correccionId, producto: guia.producto, original: { cantidad: cantidadEmpaques, unidad: 'empaques' }, corregido: { cantidad: pesoKg, unidad: 'kg' }, motivo, fecha: ahora };
      });
      if (logAudit) await logAudit(actor.id, 'CorregirPesoRemision', 'GuiaRemision', guiaId, resultado.original, resultado, motivo);
      return res.status(201).json({ success: true, ...resultado, message: `Peso real registrado: ${pesoKg} kg. La remisión permanece en tránsito.` });
    } catch (error: any) {
      return httpError(res, error);
    }
  });

  // Cambia la unidad del saldo global legado de Granja solo a partir de un
  // conteo físico consolidado en kg. El antes/después queda en auditoría.
  app.post("/api/operaciones/inventario/granja/conciliar-kg", requirePermission('inventario_bodega', 'create'), async (req, res) => {
    try {
      const actor = (req as any).usuario;
      if (!(actor?.roles || [actor?.role]).includes('Admin')) return res.status(403).json({ error: 'Solo Administración puede conciliar el inventario histórico de Granja.' });
      const inventarioId = String(req.body?.inventarioId || '');
      const cantidadKg = Number(req.body?.cantidadKg);
      const motivo = String(req.body?.motivo || '').trim();
      if (!inventarioId) return res.status(400).json({ error: 'Seleccione el saldo histórico que va a conciliar.' });
      if (!Number.isFinite(cantidadKg) || cantidadKg < 0) return res.status(400).json({ error: 'Ingrese el total en kg medido físicamente; puede ser cero.' });
      if (motivo.length < 8) return res.status(400).json({ error: 'Agregue el detalle del conteo y su evidencia con al menos 8 caracteres.' });

      const resultado = await db.transaction(async (tx: any) => {
        const saldo = await tx.query.inventario.findFirst({ where: eq(inventario.id, inventarioId) });
        if (!saldo) throw new ApiError(404, 'El saldo seleccionado ya no existe. Actualice la pantalla.');
        if (saldo.ubicacion !== 'Granja' || String(saldo.unidad).toLowerCase() === 'kg' || !/huevo/i.test(String(saldo.producto))) {
          throw new ApiError(409, 'Solo se puede conciliar un saldo histórico de huevo en cartones ubicado en Granja.');
        }
        const antes = { id: saldo.id, producto: saldo.producto, cantidad: Number(saldo.cantidad), unidad: saldo.unidad, ubicacion: saldo.ubicacion };
        const fecha = new Date().toISOString();
        await tx.update(inventario).set({ cantidad: cantidadKg, unidad: 'kg', ultima_actualizacion: fecha }).where(eq(inventario.id, inventarioId));
        const movimientoId = crypto.randomUUID();
        await tx.insert(movimientosInventario).values({
          id: movimientoId, producto: saldo.producto, cantidad: cantidadKg, unidad: 'kg',
          tipo: 'Ajuste Conteo Físico', origen: 'Conteo físico consolidado', destino: 'Granja',
          fecha, referencia_id: inventarioId, registradoPor: actor.id ? String(actor.id) : null, lote: saldo.lote || null
        });
        return { inventarioId, movimientoId, producto: saldo.producto, antes, despues: { ...antes, cantidad: cantidadKg, unidad: 'kg' }, motivo, fecha };
      });
      if (logAudit) await logAudit(actor.id, 'ConciliarSaldoHistoricoKg', 'InventarioGranja', inventarioId, resultado.antes, resultado.despues, motivo);
      return res.status(200).json({ success: true, ...resultado, message: `Saldo conciliado con el conteo físico: ${cantidadKg} kg.` });
    } catch (error: any) {
      return httpError(res, error);
    }
  });

  // ==================== CAMIONES — LECTURA DE COMPATIBILIDAD ====================

  app.get("/api/camiones", requirePermission(['rutas', 'cargas_asignadas'], 'view'), async (req, res) => {
    try {
      const rows = await db.query.camiones.findMany({ orderBy: (c: any, { asc }: any) => [asc(c.nombre)] });
      const users = await db.query.users.findMany();
      const userMap = new Map(users.map((u: any) => [u.id, u]));
      const data = rows.map((c: any) => ({
        ...c,
        camioneroNombre: c.camioneroId ? ((userMap.get(c.camioneroId) as any)?.name || null) : null,
      }));
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // ==================== CARGA — Confirmar / Rechazar (Camionero) ====================

  // Listar cargas pendientes para un camionero (todas las asignadas a sus camiones)
  app.get("/api/operaciones/cargas", requirePermission('cargas_asignadas', 'view'), async (req, res) => {
    try {
      const usuario = req.usuario;
      const esAdmin = usuario.role === 'Admin' || usuario.roles?.includes('Admin');
      const camioneroId = esAdmin ? undefined : String(usuario.id);
      const allTraslados = await db.query.traslados.findMany({ orderBy: (t: any, { desc }: any) => [desc(t.fechaSalida)] });
      const camionesRows = await db.query.camiones.findMany();
      const camionById = new Map<string, any>(camionesRows.map((c: any) => [c.id, c]));
      const users = await db.query.users.findMany();
      const userMap = new Map<string, any>(users.map((u: any) => [u.id, u]));
      const allMovimientos = await db.query.movimientosInventario.findMany();
      const movByRef = new Map<string, any[]>();
      for (const m of allMovimientos) {
        if (m.tipo === 'Traslado' && m.referencia_id) {
          if (!movByRef.has(m.referencia_id)) movByRef.set(m.referencia_id, []);
          movByRef.get(m.referencia_id)!.push(m);
        }
      }

      // Cargar 1 camión → N traslados. Mostrar solo los Pendiente (o los no recibidos), agrupados por carga_id.
      const groups = new Map<string, any>();
      for (const t of allTraslados) {
        if (!t.cargaId) continue;
        const camion = t.camionId ? camionById.get(t.camionId) : null;
        // El Comercial solo ve camiones que le asignó Administración. Admin puede
        // consultar todo para supervisar la operación.
        const camioneroDelCamion = camion?.camioneroId || null;
        if (!esAdmin && camioneroDelCamion !== camioneroId) continue;
        if (!groups.has(t.cargaId)) {
          groups.set(t.cargaId, {
            cargaId: t.cargaId,
            camionId: t.camionId,
            camionNombre: camion?.nombre || null,
            camionPlaca: camion?.placa || null,
            camioneroId: camion?.camioneroId || null,
            camioneroNombre: camion?.camioneroId ? ((userMap.get(camion.camioneroId) as any)?.name || null) : null,
            creadoPorNombre: t.creadoPorId ? ((userMap.get(t.creadoPorId) as any)?.name || null) : null,
            creadoPorId: t.creadoPorId || null,
            fechaSalida: t.fechaSalida,
            estado: t.estado,
            motivoRechazo: t.motivoRechazo || null,
            items: [],
          });
        }
        const g = groups.get(t.cargaId)!;
        g.estado = t.estado;
        g.motivoRechazo = t.motivoRechazo || g.motivoRechazo;
        const movimientos = movByRef.get(t.id) || [];
        for (const m of movimientos) {
          g.items.push({
            trasladoId: t.id,
            granjaOrigenId: t.granjaOrigenId,
            producto: m.producto,
            cantidad: m.cantidad,
            unidad: m.unidad,
          });
        }
      }
      const cargas = Array.from(groups.values());
      res.json(cargas);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Confirmar carga: todos los traslados de la carga pasan a EnTransito
  app.post("/api/operaciones/carga/:cargaId/confirmar", requirePermission('carga', 'approve'), async (req, res) => {
    try {
      const { cargaId } = req.params;
      const usuario = req.usuario;
      const camioneroId = String(usuario.id);
      const esAdmin = usuario.role === 'Admin' || usuario.roles?.includes('Admin');

      const trasladosCarga = await db.query.traslados.findMany({ where: eq(traslados.cargaId, cargaId) });
      if (trasladosCarga.length === 0) return res.status(404).json({ error: "Carga no encontrada" });

      const camionesAsignados = await db.query.camiones.findMany();
      const asignadoAlUsuario = trasladosCarga.every((t: any) => camionesAsignados.some((c: any) => c.id === t.camionId && c.camioneroId === camioneroId));
      if (!esAdmin && !asignadoAlUsuario) return res.status(403).json({ error: "Esta carga no está asignada a tu camión" });

      // Regla: quien crea NO puede confirmar
      const creadores = new Set(trasladosCarga.map((t: any) => t.creadoPorId));
      if (creadores.has(camioneroId)) {
        return res.status(403).json({ error: "La persona que crea la solicitud no puede confirmarla" });
      }

      const resultadoConfirmacion = await db.transaction(async (tx: any) => {
        const actuales = await tx.query.traslados.findMany({ where: eq(traslados.cargaId, cargaId) });
        if (actuales.length !== trasladosCarga.length || !actuales.length) throw new ApiError(409, 'La carga cambió mientras se confirmaba. Actualice la pantalla y revise su estado.');
        if (actuales.every((t: any) => ['Recibido', 'RecibidoConDiferencia'].includes(String(t.estado)))) throw new ApiError(409, 'La carga ya fue recibida en Bodega.');
        if (actuales.every((t: any) => t.estado === 'EnTransito')) return { duplicada: true as const };
        if (actuales.some((t: any) => t.estado !== 'Pendiente')) throw new ApiError(409, 'La carga tiene productos en estados distintos. Administración debe revisar la carga antes de confirmar.');
        for (const t of actuales) {
          const cambio = await tx.update(traslados).set({ estado: 'EnTransito', confirmadoPorId: camioneroId, motivoRechazo: null })
            .where(and(eq(traslados.id, t.id), eq(traslados.estado, 'Pendiente'))).returning({ id: traslados.id });
          if (!cambio.length) throw new ApiError(409, 'La carga ya cambió de estado. Actualice la pantalla antes de continuar.');
        }
        return { duplicada: false as const };
      });
      if (resultadoConfirmacion.duplicada) return res.json({ success: true, duplicada: true, message: 'Esta salida ya estaba confirmada.' });

      await logAudit?.(camioneroId, 'ConfirmarSalida', 'CargaRuta', cargaId, null, {
        camionId: trasladosCarga[0]?.camionId || null,
        traslados: trasladosCarga.map((t: any) => t.id),
        estado: 'EnTransito',
      });

      res.json({ success: true, message: 'Carga confirmada. En tránsito a bodega' });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Rechazar carga: vuelve a Pendiente/Rechazada con motivo
  app.post("/api/operaciones/carga/:cargaId/rechazar", requirePermission('carga', 'approve'), async (req, res) => {
    try {
      const { cargaId } = req.params;
      const usuario = req.usuario;
      const camioneroId = String(usuario.id);
      const esAdmin = usuario.role === 'Admin' || usuario.roles?.includes('Admin');
      const { motivo } = req.body || {};
      if (!motivo || !String(motivo).trim()) return res.status(400).json({ error: "Se requiere el motivo del rechazo" });

      const trasladosCarga = await db.query.traslados.findMany({ where: eq(traslados.cargaId, cargaId) });
      if (trasladosCarga.length === 0) return res.status(404).json({ error: "Carga no encontrada" });

      const camionesAsignados = await db.query.camiones.findMany();
      const asignadoAlUsuario = trasladosCarga.every((t: any) => camionesAsignados.some((c: any) => c.id === t.camionId && c.camioneroId === camioneroId));
      if (!esAdmin && !asignadoAlUsuario) return res.status(403).json({ error: "Esta carga no está asignada a tu camión" });

      // Regla: quien crea NO puede rechazar tampoco
      const creadores = new Set(trasladosCarga.map((t: any) => t.creadoPorId));
      if (creadores.has(camioneroId)) {
        return res.status(403).json({ error: "La persona que crea la solicitud no puede rechazarla" });
      }

      const resultadoRechazo = await db.transaction(async (tx: any) => {
        const actuales = await tx.query.traslados.findMany({ where: eq(traslados.cargaId, cargaId) });
        if (actuales.length !== trasladosCarga.length || !actuales.length) throw new ApiError(409, 'La carga cambió mientras se procesaba. Actualice la pantalla y revise su estado.');
        if (actuales.every((t: any) => t.estado === 'Rechazada')) return { duplicada: true as const, traslados: actuales };
        if (actuales.some((t: any) => t.estado !== 'Pendiente')) throw new ApiError(409, 'Solo se puede rechazar una carga pendiente de confirmación.');
        for (const t of actuales) {
          const cambio = await tx.update(traslados).set({ estado: 'Rechazada', confirmadoPorId: camioneroId, motivoRechazo: String(motivo).trim() })
            .where(and(eq(traslados.id, t.id), eq(traslados.estado, 'Pendiente'))).returning({ id: traslados.id });
          if (!cambio.length) throw new ApiError(409, 'La carga ya cambió de estado. No se restauró inventario; actualice la pantalla.');
          // Restaurar exactamente el movimiento de origen y conservar su unidad.
          const movs = await tx.query.movimientosInventario.findMany({ where: eq(movimientosInventario.referencia_id, t.id) });
          for (const m of movs) {
            if (m.tipo !== 'Traslado') continue;
            const ubicacionOrigen = String(m.origen || '').startsWith('Granja:') ? 'Granja' : String(m.origen || 'Granja');
            const inv = await tx.query.inventario.findFirst({ where: and(
              eq(inventario.producto, m.producto), eq(inventario.ubicacion, ubicacionOrigen), eq(inventario.unidad, m.unidad || 'cartones'),
            ) });
            if (inv) await tx.update(inventario).set({ cantidad: Number(inv.cantidad) + Number(m.cantidad), ultima_actualizacion: new Date().toISOString() }).where(eq(inventario.id, inv.id));
            else await tx.insert(inventario).values({ id: crypto.randomUUID(), producto: m.producto, cantidad: Number(m.cantidad), unidad: m.unidad || 'cartones', ubicacion: ubicacionOrigen, ultima_actualizacion: new Date().toISOString(), lote: m.lote || null });
          }
        }
        return { duplicada: false as const, traslados: actuales };
      });
      if (resultadoRechazo.duplicada) return res.json({ success: true, duplicada: true, message: 'Esta carga ya estaba rechazada; no se volvió a devolver inventario.' });

      await logAudit?.(camioneroId, 'RechazarSalida', 'CargaRuta', cargaId, { estado: 'Pendiente' }, {
        traslados: trasladosCarga.map((t: any) => t.id),
        estado: 'Rechazada',
        motivo: String(motivo).trim(),
      });

      res.json({ success: true, message: 'Carga rechazada: se devuelve al encargado' });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/operaciones/recepcion", requirePermission('recepciones', 'create'), async (req, res) => {
    try {
      const { trasladoId, cantidadRecibida, cantidadKgRecibida, producto, etiquetasCodigos } = req.body || {};
      const usuarioId = String(req.usuario?.id || '');
      const recepcionResponsable = String(req.usuario?.name || req.usuario?.email || usuarioId);
      if (!usuarioId) return res.status(401).json({ error: 'La sesión no identifica al responsable de recepción.' });

      if (!trasladoId) return res.status(400).json({ error: 'Indique la carga que va a recibir.' });
      const movimientoTraslado = await db.query.movimientosInventario.findFirst({ where: and(eq(movimientosInventario.referencia_id, String(trasladoId)), eq(movimientosInventario.tipo, 'Traslado')) });
      const correccionKg = await db.query.movimientosInventario.findFirst({ where: and(eq(movimientosInventario.referencia_id, String(trasladoId)), eq(movimientosInventario.tipo, 'Corrección Unidad Traslado')) });
      const unidadTrasladada = String(correccionKg?.unidad || movimientoTraslado?.unidad || 'cartones');
      const cantidadTrasladada = Number(correccionKg?.cantidad ?? movimientoTraslado?.cantidad ?? 0);
      const movimientoBase = correccionKg || movimientoTraslado;
      const productoTrasladado = String(movimientoBase?.producto || movimientoTraslado?.producto || '');
      if (!movimientoBase || !Number.isFinite(cantidadTrasladada) || cantidadTrasladada <= 0 || !productoTrasladado) {
        return res.status(409).json({ error: 'No se encontró el detalle original de esta carga. Solicite revisión a Administración.' });
      }
      const esKg = unidadTrasladada === 'kg';
      const esperadaFisica = cantidadTrasladada;
      const recibidaFisica = Number(esKg ? cantidadKgRecibida : cantidadRecibida);
      const diferenciaFisica = esperadaFisica - recibidaFisica;
      const diferencia = esKg ? 0 : diferenciaFisica;
      if (!Number.isFinite(recibidaFisica) || recibidaFisica < 0 || (!esKg && !Number.isInteger(recibidaFisica))) {
        return res.status(400).json({ error: esKg ? 'Ingrese el peso recibido en kg.' : 'Ingrese una cantidad recibida válida.' });
      }
      if (!producto || String(producto) !== productoTrasladado) return res.status(409).json({ error: 'El producto no coincide con el registro de origen.' });
      if (unidadTrasladada !== 'kg' && /huevo/i.test(productoTrasladado)) {
        return res.status(409).json({ error: 'Este traslado histórico de huevo está en cartones. Administración debe confirmar el peso y registrar una corrección trazable en kg antes de recibirlo.' });
      }
      const unidadFisica = esKg ? 'kg' : unidadTrasladada;

      // Recepción ciega: solo Administración clasifica y explica la diferencia.
      // El bodeguero registra el conteo físico; el servidor calcula la comparación.
      const tipoDiferencia = diferenciaFisica > 0 ? 'alerta' : diferenciaFisica < 0 ? 'sobrante' : null;
      const motivoFinal = diferenciaFisica !== 0 ? 'Diferencia pendiente de revisión por Administración.' : null;

      const datosCoinciden = (existente: any) =>
        (esKg
          ? Number(existente.cantidadKgEsperada) === esperadaFisica && Number(existente.cantidadKgRecibida) === recibidaFisica
          : Number(existente.cantidadEsperada) === esperadaFisica && Number(existente.cantidadRecibida) === recibidaFisica);
      const conflictoReintento = () => res.status(409).json({
        error: 'Esta carga ya se recibió con otro conteo. No se cambió el inventario; solicita una corrección al administrador.'
      });

      // Reintentar una recepción cuyo acuse se perdió no debe sumar inventario dos veces.
      const recepcionPrevia = await db.query.recepciones.findFirst({
        where: eq(recepciones.trasladoId, String(trasladoId))
      });
      if (recepcionPrevia) {
        if (!datosCoinciden(recepcionPrevia)) return conflictoReintento();
        return res.status(200).json({
          success: true,
          duplicada: true,
          recepcionId: recepcionPrevia.id,
          cantidadRecibida: recepcionPrevia.cantidadRecibida,
          cantidadKgRecibida: recepcionPrevia.cantidadKgRecibida,
          fechaRecepcion: recepcionPrevia.fechaRecepcion,
          responsableRecepcion: recepcionPrevia.responsableRecepcion,
          message: 'Esta recepción ya estaba registrada; no se volvió a sumar inventario.'
        });
      }

      const trasladoPendiente = await db.query.traslados.findFirst({ where: eq(traslados.id, String(trasladoId)) });
      if (!trasladoPendiente) return res.status(404).json({ error: 'No se encontró el traslado.' });
      if (trasladoPendiente.estado !== 'EnTransito') {
        return res.status(409).json({ error: 'Transporte debe confirmar la salida antes de que Bodega reciba esta carga.' });
      }

      // Etiquetas escaneadas por el bodeguero (opcional): se validan y se marcan EnBodega
      // al confirmar. Cada etiqueta es 1 cartón (1 etiqueta = 1 cartón del galerón).
      const codigos = Array.isArray(etiquetasCodigos) ? etiquetasCodigos.map(c => String(c).trim()).filter(Boolean) : [];
      const etiquetasAIngresar: any[] = [];
      if (recibidaFisica === 0 && codigos.length > 0) {
        return res.status(400).json({ error: 'No se pueden recibir etiquetas cuando el peso recibido es 0 kg.' });
      }
      if (codigos.length > 0) {
        for (const codigo of codigos) {
          const etiqueta = await db.query.etiquetas.findFirst({ where: eq(etiquetas.codigoUnico, codigo) });
          if (!etiqueta) {
            return res.status(400).json({ error: `Etiqueta ${codigo} no encontrada` });
          }
          if (etiqueta.producto !== producto) {
            return res.status(400).json({ error: `Etiqueta ${codigo} corresponde a ${etiqueta.producto}, no a ${producto}` });
          }
          if (etiqueta.estado !== 'Generada') {
            return res.status(400).json({ error: `Etiqueta ${codigo} está ${etiqueta.estado} — ya fue recibida o está en otro proceso` });
          }
          etiquetasAIngresar.push(etiqueta);
        }
      }

      const resultadoRecepcion = await db.transaction(async (tx) => {
        // Revalidar dentro de la transacción cubre dos envíos simultáneos.
        const existente = await tx.query.recepciones.findFirst({
          where: eq(recepciones.trasladoId, String(trasladoId))
        });
        if (existente) return { duplicada: true as const, conflicto: !datosCoinciden(existente), recepcion: existente };
        const trasladoActual = await tx.query.traslados.findFirst({ where: eq(traslados.id, String(trasladoId)) });
        if (!trasladoActual || trasladoActual.estado !== 'EnTransito') {
          throw new ApiError(409, 'Transporte debe confirmar la salida antes de que Bodega reciba esta carga.');
        }

        // 1. Create Recepcion
        const recepcionId = crypto.randomUUID();
        const fechaRecepcion = new Date().toISOString();
        await tx.insert(recepciones).values({
          id: recepcionId,
          trasladoId: trasladoId,
          fechaRecepcion,
          cantidadEsperada: esKg ? 0 : esperadaFisica,
          cantidadRecibida: esKg ? 0 : recibidaFisica,
          diferencia,
          cantidadKgEsperada: esKg ? esperadaFisica : null,
          cantidadKgRecibida: esKg ? recibidaFisica : null,
          diferenciaKg: esKg ? diferenciaFisica : null,
          motivoDiferencia: motivoFinal,
          tipoDiferencia,
          responsableRecepcion: recepcionResponsable,
          estado: diferenciaFisica === 0 ? 'Conforme' : 'ConDiferencia'
        });

        // 2. Update Traslado Status
        const trasladoRecibido = await tx.update(traslados)
          .set({ 
            estado: diferenciaFisica === 0 ? 'Recibido' : 'RecibidoConDiferencia',
            fechaLlegada: fechaRecepcion
          })
          .where(and(eq(traslados.id, trasladoId), eq(traslados.estado, 'EnTransito')))
          .returning({ id: traslados.id });
        if (!trasladoRecibido.length) throw new ApiError(409, 'Otra sesión ya procesó esta recepción. Actualice la pantalla; no se volvió a sumar inventario.');

        // 3. Update Inventory in Bodega (Sum received amount)
        const inventoryItem = await tx.query.inventario.findFirst({
          where: and(
            eq(inventario.producto, producto),
            eq(inventario.ubicacion, 'Bodega Central'),
            eq(inventario.unidad, unidadFisica)
          )
        });

        if (recibidaFisica > 0) {
          if (inventoryItem) {
            if (inventoryItem.unidad !== unidadFisica) throw new ApiError(409, `La unidad recibida (${unidadFisica}) no coincide con el inventario de Bodega (${inventoryItem.unidad}).`);
            await tx.update(inventario)
              .set({
                cantidad: sql`${inventario.cantidad} + ${recibidaFisica}`,
                ultima_actualizacion: new Date().toISOString()
              })
              .where(eq(inventario.id, inventoryItem.id));
          } else {
            await tx.insert(inventario).values({
              id: crypto.randomUUID(),
              producto: producto,
              cantidad: recibidaFisica,
              unidad: unidadFisica,
              ubicacion: 'Bodega Central',
              ultima_actualizacion: new Date().toISOString()
            });
          }
        }

        const movimientoTrasladoOriginal = await tx.query.movimientosInventario.findFirst({ where: and(eq(movimientosInventario.referencia_id, String(trasladoId)), eq(movimientosInventario.tipo, 'Traslado')) });
        const loteTraslado = movimientoTrasladoOriginal?.lote || null;

        // 4. Register Final Movement
        if (recibidaFisica > 0) {
          await tx.insert(movimientosInventario).values({
            id: crypto.randomUUID(),
            producto: producto,
            cantidad: recibidaFisica,
            unidad: unidadFisica,
            tipo: 'Recepción Bodega',
            origen: 'Granja',
            destino: 'Bodega Central',
            fecha: new Date().toISOString(),
            referencia_id: recepcionId,
            registradoPor: usuarioId ? String(usuarioId) : (req.usuario?.id ? String(req.usuario.id) : null),
            lote: loteTraslado
          });
        }

        // 5. La diferencia queda en una cuenta transitoria para revisión. No se
        // registra como merma hasta que Administración determine su causa.
        if (diferenciaFisica > 0) {
          await tx.insert(movimientosInventario).values({
            id: crypto.randomUUID(),
            producto: producto,
            cantidad: diferenciaFisica,
            unidad: unidadFisica,
            tipo: 'Diferencia pendiente de conciliación',
            origen: 'Granja',
            destino: 'Diferencia pendiente de revisión',
            fecha: new Date().toISOString(),
            referencia_id: recepcionId,
            registradoPor: usuarioId ? String(usuarioId) : (req.usuario?.id ? String(req.usuario.id) : null),
            lote: loteTraslado
          });
        }

        // 7. Etiquetas escaneadas → EnBodega con fecha de recepción + traza
        const ahora = new Date().toISOString();
        for (const etiqueta of etiquetasAIngresar) {
          await tx.update(etiquetas).set({
            estado: 'EnBodega',
            ubicacionActual: 'Bodega Central',
            fechaRecepcion: ahora,
          }).where(eq(etiquetas.id, etiqueta.id));
          await tx.insert(traza_etiqueta).values({
            id: crypto.randomUUID(),
            etiquetaId: etiqueta.id,
            tipoEvento: 'Recibida',
            ubicacion: 'Bodega Central',
            documentoRef: trasladoId,
            usuarioId: usuarioId,
            fecha: ahora,
            observaciones: `Recibida de granja (traslado ${trasladoId}) por ${recepcionResponsable}`,
          });
        }
        return { duplicada: false as const, conflicto: false as const, recepcionId, fechaRecepcion };
      });

      if (resultadoRecepcion.duplicada) {
        if (resultadoRecepcion.conflicto) return conflictoReintento();
        return res.status(200).json({
          success: true,
          duplicada: true,
          recepcionId: resultadoRecepcion.recepcion.id,
          cantidadRecibida: resultadoRecepcion.recepcion.cantidadRecibida,
          cantidadKgRecibida: resultadoRecepcion.recepcion.cantidadKgRecibida,
          fechaRecepcion: resultadoRecepcion.recepcion.fechaRecepcion,
          responsableRecepcion: resultadoRecepcion.recepcion.responsableRecepcion,
          message: 'Esta recepción ya estaba registrada; no se volvió a sumar inventario.'
        });
      }

      await logAudit?.(usuarioId, 'Recibir', 'Traslado', String(trasladoId), { estado: 'EnTransito' }, {
        recepcionId: resultadoRecepcion.recepcionId,
        producto: productoTrasladado,
        cantidadEsperada: esperadaFisica,
        cantidadRecibida: recibidaFisica,
        unidad: unidadFisica,
        diferencia: diferenciaFisica,
        estado: diferenciaFisica === 0 ? 'Conforme' : 'Diferencia pendiente de revisión',
      }, diferenciaFisica !== 0 ? 'Diferencia en conteo físico; causa pendiente de Administración.' : undefined);
      
      res.status(200).json({
        success: true,
        duplicada: false,
        recepcionId: resultadoRecepcion.recepcionId,
        fechaRecepcion: resultadoRecepcion.fechaRecepcion,
        responsableRecepcion: recepcionResponsable,
        message: 'Recepción registrada y bodega actualizada',
        etiquetasIngresadas: etiquetasAIngresar.map(e => e.codigoUnico),
      });
    } catch (error: any) {
      httpError(res, error);
    }
  });

  // Comparación completa de recepciones, exclusiva de Administración.
  app.get("/api/operaciones/recepciones", requirePermission(['recepciones', 'inventario_bodega'], 'view'), async (req, res) => {
    try {
      const usuario = (req as any).usuario;
      const roles = Array.isArray(usuario?.roles) ? usuario.roles : [usuario?.role].filter(Boolean);
      if (!roles.includes('Admin')) return res.status(403).json({ error: 'La comparación de cantidades es exclusiva de Administración.' });
      const rows = await db.query.recepciones.findMany({
        orderBy: desc(recepciones.fechaRecepcion)
      });
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // ==================== F1 — GUÍAS DE REMISIÓN (cadena granja → bodega) ====================

  // Emitir guía de remisión (la granja no pesa ni etiqueta: solo remite cartones)
  app.post("/api/operaciones/remision", requirePermission(['produccion', 'carga_camion'], 'create'), async (req, res) => {
    try {
      const { granjaId, producto, cartones, cantidadKg, lote, transporte } = req.body;
      const idempotencyKey = String(req.body?.idempotencyKey || crypto.randomUUID());
      const actorId = String(req.usuario?.id || '');
      const responsable = String(req.usuario?.name || req.usuario?.email || actorId);
      if (!actorId) return res.status(401).json({ error: 'La sesión no identifica a quien emite la remisión.' });
      if (!granjaId || !producto || (cartones == null && cantidadKg == null) || idempotencyKey.length > 80) {
        return res.status(400).json({ error: "Granja, producto y cantidad son requeridos" });
      }
      const unidad = cantidadKg != null ? 'kg' : 'cartones';
      const cantidad = Number(cantidadKg ?? cartones);
      if (!Number.isFinite(cantidad) || cantidad <= 0) return res.status(400).json({ error: 'La cantidad debe ser mayor a cero.' });
      if (unidad !== 'kg' && !Number.isInteger(cantidad)) return res.status(400).json({ error: 'La cantidad de cartones debe ser un número entero.' });

      const remisionCreada = await db.transaction(async (tx: any) => {
        const remisionExistente = await tx.query.guias_remision.findFirst({ where: eq(guias_remision.id, idempotencyKey) });
        if (remisionExistente) {
          const cantidadExistente = unidad === 'kg' ? Number(remisionExistente.cantidadKgEsperada) : Number(remisionExistente.cartonesEsperados);
          if (remisionExistente.granjaId !== String(granjaId) || remisionExistente.producto !== producto
            || remisionExistente.unidad !== unidad || cantidadExistente !== cantidad || (remisionExistente.lote || null) !== (lote || null)) {
            throw new ApiError(409, 'Esta solicitud ya emitió otra remisión. No se volvió a mover el inventario.');
          }
          return { duplicada: true as const, guiaId: remisionExistente.id, consecutivo: remisionExistente.consecutivo };
        }
        const granja = await tx.query.granjas.findFirst({ where: eq(schema.granjas.id, String(granjaId)) });
        if (!granja) throw new ApiError(404, 'La granja seleccionada no existe.');
        // 1. Verify stock in Granja
        const stockGranja = await tx.query.inventario.findFirst({
          where: and(eq(inventario.producto, producto), eq(inventario.ubicacion, 'Granja'), eq(inventario.unidad, unidad))
        });
        if (!stockGranja || stockGranja.unidad !== unidad || stockGranja.cantidad < cantidad) {
          throw new ApiError(400, "Stock insuficiente en granja para esta remisión");
        }

        // 2. Create guía
        const guiaId = idempotencyKey;
        const consecutivo = nextRemisionConsecutivo();
        await tx.insert(guias_remision).values({
          id: guiaId,
          consecutivo,
          granjaId: String(granjaId),
          fecha: new Date().toISOString(),
          producto,
          cartonesEsperados: unidad === 'kg' ? 0 : cantidad,
          cantidadKgEsperada: unidad === 'kg' ? cantidad : null,
          unidad,
          lote: lote || null,
          responsable,
          transporte: transporte || 'Camión Ruta 1',
          estado: 'EnTransito'
        });

        // 3. Decrement Granja stock, add EnTransito
        const stockGranjaActualizado = await tx.update(inventario)
          .set({ cantidad: stockGranja.cantidad - cantidad, ultima_actualizacion: new Date().toISOString() })
          .where(and(eq(inventario.id, stockGranja.id), eq(inventario.cantidad, Number(stockGranja.cantidad))))
          .returning({ id: inventario.id });
        if (!stockGranjaActualizado.length) throw new ApiError(409, 'El inventario de la granja cambió durante la remisión. Actualice la pantalla y vuelva a intentarlo.');

        const enTransito = await tx.query.inventario.findFirst({
          where: and(eq(inventario.producto, producto), eq(inventario.ubicacion, 'EnTransito'), eq(inventario.unidad, unidad))
        });
        if (enTransito) {
          if (enTransito.unidad !== unidad) throw new ApiError(409, `La unidad del tránsito (${enTransito.unidad}) no coincide con la remisión (${unidad}).`);
          await tx.update(inventario)
            .set({ cantidad: sql`${inventario.cantidad} + ${cantidad}`, ultima_actualizacion: new Date().toISOString() })
            .where(eq(inventario.id, enTransito.id));
        } else {
          await tx.insert(inventario).values({
            id: crypto.randomUUID(),
            producto,
            cantidad,
            unidad,
            ubicacion: 'EnTransito',
            ultima_actualizacion: new Date().toISOString()
          });
        }

        // 4. Movement record
        await tx.insert(movimientosInventario).values({
          id: crypto.randomUUID(),
          producto,
          cantidad,
          unidad,
          tipo: 'Remisión',
          origen: 'Granja',
          destino: 'Bodega Central',
          fecha: new Date().toISOString(),
          referencia_id: guiaId,
          registradoPor: actorId,
          lote: lote || null
        });
        return { duplicada: false as const, guiaId, consecutivo, granjaNombre: String(granja.nombre), producto, cantidad, unidad };
      });

      if (!remisionCreada.duplicada) await logAudit?.(actorId, 'Emitir', 'GuiaRemision', remisionCreada.guiaId, null, {
        ...remisionCreada, estado: 'EnTransito', transporte: transporte || 'Camión Ruta 1',
      });
      res.status(remisionCreada.duplicada ? 200 : 201).json({ success: true, duplicada: remisionCreada.duplicada,
        message: remisionCreada.duplicada ? 'Esta remisión ya estaba registrada; no se volvió a mover el inventario.' : 'Guía de remisión emitida',
        consecutivo: remisionCreada.consecutivo, guiaId: remisionCreada.guiaId });
    } catch (error: any) {
      httpError(res, error);
    }
  });

  // Listar guías de remisión
  app.get("/api/operaciones/remisiones", requirePermission(['produccion', 'inventario_bodega'], 'view'), async (req, res) => {
    try {
      const usuario = req.usuario;
      const roles = Array.isArray(usuario?.roles) ? usuario.roles : [usuario?.role].filter(Boolean);
      if (roles.includes('Bodeguero') && !roles.includes('Admin')) return res.status(403).json({ error: 'La cantidad enviada se consulta desde el panel administrativo.' });
      const data = await db.query.guias_remision.findMany({ orderBy: (g: any, { desc }: any) => [desc(g.fecha)] });
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Recepción de remisión en bodega (conteo + báscula → diferencia controlada)
  app.post("/api/operaciones/recepcion-remision", requirePermission('recepciones', 'create'), async (req, res) => {
    try {
      const { guiaId, cantidadRecibida, pesoBruto, cantidadKg } = req.body || {};
      const usuarioId = String(req.usuario?.id || '');
      const responsableRecepcion = String(req.usuario?.name || req.usuario?.email || usuarioId);
      if (!usuarioId) return res.status(401).json({ error: 'La sesión no identifica al responsable de recepción.' });
      if (!guiaId || (cantidadRecibida == null && cantidadKg == null)) {
        return res.status(400).json({ error: "Guía y cantidad recibida son requeridos" });
      }

      const resultadoRecepcion = await db.transaction(async (tx) => {
        const guia = await tx.query.guias_remision.findFirst({ where: eq(guias_remision.id, guiaId) });
        if (!guia) throw new ApiError(404, "Guía de remisión no encontrada");
        const unidadFisica = guia.unidad || 'cartones';
        if (unidadFisica === 'kg' && cantidadKg == null) throw new ApiError(400, 'Indique cantidadKg recibida en la báscula.');
        if (unidadFisica !== 'kg' && cantidadRecibida == null) throw new ApiError(400, 'Indique la cantidad de cartones recibida.');
        const recibida = unidadFisica === 'kg' ? 0 : Number(cantidadRecibida);
        const recibidaFisica = unidadFisica === 'kg' ? Number(cantidadKg) : recibida;
        if (!Number.isFinite(recibidaFisica) || recibidaFisica < 0 || (unidadFisica !== 'kg' && !Number.isInteger(recibidaFisica))) throw new ApiError(400, 'La cantidad recibida debe ser válida y no negativa.');
        const recepcionExistente = await tx.query.recepciones.findFirst({ where: eq(recepciones.guiaRemisionId, String(guiaId)) });
        if (recepcionExistente) {
          const recibidaPrevia = unidadFisica === 'kg' ? Number(recepcionExistente.cantidadKgRecibida) : Number(recepcionExistente.cantidadRecibida);
          if (recibidaPrevia !== recibidaFisica) throw new ApiError(409, 'Esta guía ya se recibió con otro conteo. No se cambió el inventario; Administración debe revisar la recepción.');
          return { duplicada: true as const, guiaId: guia.id, consecutivo: guia.consecutivo, cantidadRecibida: recibidaFisica, unidad: unidadFisica };
        }
        if (guia.estado !== 'EnTransito') throw new ApiError(409, `No se puede recibir una guía en estado ${guia.estado}`);
        const esperadaFisica = unidadFisica === 'kg' ? Number(guia.cantidadKgEsperada) : Number(guia.cartonesEsperados);
        if (!Number.isFinite(esperadaFisica) || esperadaFisica <= 0) throw new ApiError(409, 'La cantidad de origen no es válida. Solicite revisión a Administración.');
        const esperada = unidadFisica === 'kg' ? 0 : esperadaFisica;
        const diferenciaFisica = esperadaFisica - recibidaFisica;
        const diferencia = unidadFisica === 'kg' ? 0 : diferenciaFisica;

        // Quien recibe solo registra el conteo físico. Administración determina
        // la causa y clasificación de cualquier diferencia.
        const tipoDiferencia = diferenciaFisica > 0 ? 'alerta' : diferenciaFisica < 0 ? 'sobrante' : null;
        const motivoFinal = diferenciaFisica !== 0 ? 'Diferencia pendiente de revisión por Administración.' : null;

        // 1. Recepción
        const recepcionId = crypto.randomUUID();
        await tx.insert(recepciones).values({
          id: recepcionId,
          guiaRemisionId: guiaId,
          fechaRecepcion: new Date().toISOString(),
          cantidadEsperada: esperada,
          cantidadRecibida: recibida,
          diferencia,
          cantidadKgEsperada: unidadFisica === 'kg' ? esperadaFisica : null,
          cantidadKgRecibida: unidadFisica === 'kg' ? recibidaFisica : null,
          diferenciaKg: unidadFisica === 'kg' ? diferenciaFisica : null,
          pesoBruto: pesoBruto != null ? Number(pesoBruto) : null,
          motivoDiferencia: motivoFinal,
          tipoDiferencia,
          responsableRecepcion,
          estado: diferenciaFisica === 0 ? 'Conforme' : 'ConDiferencia'
        });

        // 2. Guía → Recibida
        const guiaRecibida = await tx.update(guias_remision)
          .set({
            estado: diferenciaFisica === 0 ? 'Recibida' : 'RecibidaConDiferencia',
            recibidoEn: new Date().toISOString()
          })
          .where(and(eq(guias_remision.id, guiaId), eq(guias_remision.estado, 'EnTransito')))
          .returning({ id: guias_remision.id });
        if (!guiaRecibida.length) throw new ApiError(409, 'Otra sesión ya procesó esta recepción. Actualice la pantalla; no se volvió a sumar inventario.');

        // 3. Cerrar en tránsito lo despachado; la diferencia se revisará antes
        // de clasificarla como desperdicio o sobrante.
        const enTransito = await tx.query.inventario.findFirst({
          where: and(eq(inventario.producto, guia.producto), eq(inventario.ubicacion, 'EnTransito'), eq(inventario.unidad, unidadFisica))
        });
        if (!enTransito || Number(enTransito.cantidad) < esperadaFisica) throw new ApiError(409, 'El inventario en tránsito no alcanza para esta remisión. No se modificó el stock; solicita una conciliación.');
        const restante = Number(enTransito.cantidad) - esperadaFisica;
        if (restante <= 0) {
          const retirado = await tx.delete(inventario)
            .where(and(eq(inventario.id, enTransito.id), eq(inventario.cantidad, Number(enTransito.cantidad))))
            .returning({ id: inventario.id });
          if (!retirado.length) throw new ApiError(409, 'El inventario en tránsito cambió durante la recepción. Actualice e inténtelo de nuevo.');
        } else {
          const actualizado = await tx.update(inventario)
            .set({ cantidad: restante, ultima_actualizacion: new Date().toISOString() })
            .where(and(eq(inventario.id, enTransito.id), eq(inventario.cantidad, Number(enTransito.cantidad))))
            .returning({ id: inventario.id });
          if (!actualizado.length) throw new ApiError(409, 'El inventario en tránsito cambió durante la recepción. Actualice e inténtelo de nuevo.');
        }

        if (recibidaFisica > 0) {
          const bodegaItem = await tx.query.inventario.findFirst({
            where: and(eq(inventario.producto, guia.producto), eq(inventario.ubicacion, 'Bodega Central'), eq(inventario.unidad, unidadFisica))
          });
          if (bodegaItem) {
            if (bodegaItem.unidad !== unidadFisica) throw new ApiError(409, `La unidad de recepción (${unidadFisica}) no coincide con el inventario de Bodega (${bodegaItem.unidad}). Realice un conteo y conversión controlados antes de mezclar unidades.`);
            await tx.update(inventario)
              .set({ cantidad: sql`${inventario.cantidad} + ${recibidaFisica}`, ultima_actualizacion: new Date().toISOString() })
              .where(eq(inventario.id, bodegaItem.id));
          } else {
            await tx.insert(inventario).values({
              id: crypto.randomUUID(),
              producto: guia.producto,
              cantidad: recibidaFisica,
              unidad: unidadFisica,
              ubicacion: 'Bodega Central',
              ultima_actualizacion: new Date().toISOString()
            });
          }
        }

        // 4. Movimiento del conteo físico recibido.
        if (recibidaFisica > 0) await tx.insert(movimientosInventario).values({
          id: crypto.randomUUID(),
          producto: guia.producto,
          cantidad: recibidaFisica,
          unidad: unidadFisica,
          tipo: 'Recepción Bodega',
          origen: 'EnTransito',
          destino: 'Bodega Central',
          fecha: new Date().toISOString(),
          referencia_id: recepcionId,
          registradoPor: usuarioId,
          lote: guia.lote || null
        });

        // 5. Los faltantes salen a una cuenta transitoria hasta su conciliación.
        if (diferenciaFisica > 0) {
          await tx.insert(movimientosInventario).values({
            id: crypto.randomUUID(),
            producto: guia.producto,
            cantidad: diferenciaFisica,
            unidad: unidadFisica,
            tipo: 'Diferencia pendiente de conciliación',
            origen: 'EnTransito',
            destino: 'Diferencia pendiente de revisión',
            fecha: new Date().toISOString(),
            referencia_id: recepcionId,
            registradoPor: usuarioId,
            lote: guia.lote || null
          });
        }

        // 7. Punto de custodia con báscula: peso de llegada a bodega
        if (pesoBruto != null) {
          await registrarPesoPunto({
            cliente: tx,
            referenciaId: recepcionId,
            tipoReferencia: 'Recepción de Remisión',
            producto: guia.producto,
            cantidadUnidades: recibidaFisica,
            pesoReal: Number(pesoBruto),
            unidad: unidadFisica,
            responsable: responsableRecepcion,
            ubicacion: 'Bodega Central',
            observaciones: `Remisión ${guia.consecutivo}`
          });
        }
        return { duplicada: false as const, guiaId: guia.id, consecutivo: guia.consecutivo, producto: guia.producto, unidad: unidadFisica, cantidadEsperada: esperadaFisica, cantidadRecibida: recibidaFisica, diferencia: diferenciaFisica, tipoDiferencia };
      });

      if (resultadoRecepcion.duplicada) return res.json({ success: true, duplicada: true, message: 'Esta guía ya estaba recibida; no se volvió a sumar inventario.' });
      await logAudit?.(usuarioId, 'Recibir', 'GuiaRemision', String(guiaId), { estado: 'EnTransito' }, {
        ...resultadoRecepcion,
        estado: resultadoRecepcion.diferencia === 0 ? 'Conforme' : 'Diferencia pendiente de revisión',
      }, resultadoRecepcion.diferencia !== 0 ? 'Causa pendiente de conciliación administrativa.' : undefined);
      res.json({ success: true, message: 'Recepción registrada. Administración revisará cualquier diferencia.' });
    } catch (error: any) {
      httpError(res, error);
    }
  });

  // Alistamiento en bodega: arma galerones de N cartones y emite etiquetas QR (nacen en bodega)
  app.post("/api/operaciones/alistamiento", requirePermission('inventario_bodega', 'create'), async (req, res) => {
    const KG_POR_ETIQUETA = 30;
    try {
      const { guiaId, producto, cartones, cantidadKg, granjaOrigen, lote, clasificacion, pesoBruto, unidad } = req.body;
      const actorId = String((req as any).usuario?.id || '');
      const actorNombre = String((req as any).usuario?.name || (req as any).usuario?.email || actorId);
      const alistamientoId = String(req.body?.idempotencyKey || (guiaId ? `alistamiento:${guiaId}` : crypto.randomUUID()));
      if (!actorId) throw new ApiError(401, 'La sesión no identifica a quien alista el producto.');
      const esKgSolicitado = cantidadKg != null || unidad === 'kg';
      if (!producto || (esKgSolicitado ? cantidadKg == null : cartones == null)) {
        return res.status(400).json({ error: "Producto y cantidad son requeridos" });
      }
      const cantidadPorEtiqueta = Number(esKgSolicitado ? req.body.kgPorEtiqueta : req.body.cartonesPorGaleron) || KG_POR_ETIQUETA;
      const total = Number(esKgSolicitado ? cantidadKg : cartones);
      if (!Number.isFinite(total) || total <= 0) return res.status(400).json({ error: "La cantidad debe ser mayor a cero" });
      if (!esKgSolicitado && !Number.isInteger(total)) return res.status(400).json({ error: 'La cantidad de cartones debe ser un número entero.' });
      if (alistamientoId.length > 100) return res.status(400).json({ error: 'La referencia de alistamiento no es válida.' });

      const etiquetasCreadas: { id: string; codigoUnico: string; cantidad: number }[] = [];
      const resultadoAlistamiento = await db.transaction(async (tx: any) => {
        const movimientoPrevio = await tx.query.movimientosInventario.findFirst({ where: and(
          eq(movimientosInventario.referencia_id, alistamientoId), eq(movimientosInventario.tipo, 'Alistamiento'),
        ) });
        if (movimientoPrevio) {
          if (movimientoPrevio.producto !== producto || Number(movimientoPrevio.cantidad) !== total || (movimientoPrevio.unidad || 'cartones') !== (esKgSolicitado ? 'kg' : 'cartones')) {
            throw new ApiError(409, 'Esta solicitud ya alistó otro detalle. No se volvió a descontar inventario.');
          }
          const eventos = await tx.query.traza_etiqueta.findMany({ where: eq(traza_etiqueta.documentoRef, alistamientoId) });
          const etiquetasPrevias = eventos.length ? await tx.query.etiquetas.findMany({ where: inArray(etiquetas.id, eventos.map((evento: any) => evento.etiquetaId)) }) : [];
          return { duplicada: true as const, alistamientoId, etiquetas: etiquetasPrevias.map((e: any) => ({ id: e.id, codigoUnico: e.codigoUnico, cantidad: Number(e.cantidad) })) };
        }
        if (guiaId) {
          const guia = await tx.query.guias_remision.findFirst({ where: eq(guias_remision.id, String(guiaId)) });
          if (!guia) throw new ApiError(404, 'No se encontró la guía de origen.');
          if (guia.producto !== producto) throw new ApiError(409, 'El producto no coincide con la guía de origen.');
          const etiquetasExistentes = await tx.query.etiquetas.findMany({ where: eq(etiquetas.guiaRemisionId, String(guiaId)) });
          if (etiquetasExistentes.length) throw new ApiError(409, 'Esta guía ya fue alistada con otra solicitud. No se volvió a descontar inventario.');
          if (!['Recibida', 'RecibidaConDiferencia'].includes(String(guia.estado))) throw new ApiError(409, 'Solo se puede alistar una guía recibida en Bodega.');
        }
        // 1. Validar stock en Bodega Central (las etiquetas identifican existencia ya contada)
        const unidadSolicitada = esKgSolicitado ? 'kg' : 'cartones';
        const stockBodega = await tx.query.inventario.findFirst({
          where: and(eq(inventario.producto, producto), eq(inventario.ubicacion, 'Bodega Central'), eq(inventario.unidad, unidadSolicitada))
        });
        const esKg = unidadSolicitada === 'kg';
        // La cantidadKg es la masa neta de producto bajo custodia; pesoBruto
        // es una captura adicional de báscula y no debe cambiar el saldo stock.
        const cantidadValidar = total;
        if (!stockBodega || stockBodega.unidad !== (esKg ? 'kg' : 'cartones') || stockBodega.cantidad < cantidadValidar) {
          throw new ApiError(400, "Stock insuficiente en Bodega Central para alistar");
        }

        // 2. Armar galerones
        const galerones: number[] = [];
        let restante = total;
        while (restante > 0) {
          galerones.push(Math.min(cantidadPorEtiqueta, restante));
          restante -= Math.min(cantidadPorEtiqueta, restante);
        }

        const fechaDia = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const bodega = 'BOD';
        const sec = Date.now();
        const fechaAlistamiento = new Date().toISOString();
        // El pesoBruto recibido es del lote completo: se reparte equitativamente entre los galerones armados
        const pesoPorGaleron = pesoBruto != null ? Number(pesoBruto) / galerones.length : null;

        for (let i = 0; i < galerones.length; i++) {
          const id = crypto.randomUUID();
          const codigoUnico = `ETQ-${fechaDia}-${bodega}-${sec}-${i + 1}`;
          await tx.insert(etiquetas).values({
            id,
            codigoUnico,
            producto,
            cantidad: galerones[i],
            unidad: esKg ? 'kg' : 'cartones',
            pesoBruto: pesoPorGaleron,
            pesoNeto: esKg ? galerones[i] : null,
            saldoKg: esKg ? galerones[i] : null,
            pesoOrigen: esKg ? 'Manual' : null,
            pesoRegistradoPor: esKg ? actorId : null,
            pesoRegistradoEn: esKg ? new Date().toISOString() : null,
            pesoBodega: pesoPorGaleron,
            fechaProduccion: new Date().toISOString(),
            fechaEmpaque: new Date().toISOString(),
            granjaOrigen: granjaOrigen || null,
            galeronOrigen: `Galerón ${i + 1}`,
            clasificacion: clasificacion || null,
            estado: 'EnBodega',
            ubicacionActual: 'Bodega Central',
            lote: lote || null,
            guiaRemisionId: guiaId || null
          });
          await tx.insert(traza_etiqueta).values({
            id: crypto.randomUUID(),
            etiquetaId: id,
            tipoEvento: 'Alistamiento',
            ubicacion: 'Bodega Central',
            documentoRef: alistamientoId,
            usuarioId: actorId,
            fecha: fechaAlistamiento,
            observaciones: esKg ? `Etiqueta con ${galerones[i]} kg` : `Galerón armado con ${galerones[i]} cartones`
          });
          etiquetasCreadas.push({ id, codigoUnico, cantidad: galerones[i] });
        }

        // El stock a granel se convierte a stock etiquetado: reducir el saldo
        // a granel y dejar el movimiento de reclasificación evita duplicar existencias.
        const stockAlistado = await tx.update(inventario)
          .set({ cantidad: Number(stockBodega.cantidad) - total, ultima_actualizacion: fechaAlistamiento })
          .where(and(eq(inventario.id, stockBodega.id), eq(inventario.cantidad, Number(stockBodega.cantidad))))
          .returning({ id: inventario.id });
        if (!stockAlistado.length) throw new ApiError(409, 'El inventario de Bodega cambió durante el alistamiento. Actualice la pantalla y vuelva a intentarlo.');
        await tx.insert(movimientosInventario).values({
          id: crypto.randomUUID(), producto, cantidad: total, unidad: unidadSolicitada, tipo: 'Alistamiento',
          origen: 'Bodega Central', destino: 'Inventario etiquetado Bodega', fecha: fechaAlistamiento,
          referencia_id: alistamientoId, registradoPor: actorId, lote: lote || null,
        });

        // 3. Si viene guía, marcarla como Alistada
        if (guiaId) {
          const guia = await tx.query.guias_remision.findFirst({ where: eq(guias_remision.id, guiaId) });
          if (!guia) throw new ApiError(404, "Guía de remisión no encontrada");
          if (guia.estado === 'Recibida' || guia.estado === 'RecibidaConDiferencia') {
            await tx.update(guias_remision).set({ estado: 'Alistada' }).where(eq(guias_remision.id, guiaId));
          }
        }

        // 4. Punto de custodia con báscula: peso del lote alistado en bodega
        if (pesoBruto != null) {
          await registrarPesoPunto({
            cliente: tx,
            referenciaId: alistamientoId,
            tipoReferencia: 'Alistamiento',
            producto,
            cantidadUnidades: total,
            pesoReal: Number(pesoBruto),
            responsable: actorNombre,
            ubicacion: 'Bodega Central',
            observaciones: `${galerones.length} galerón(es) armados`
          });
        }
        return { duplicada: false as const, alistamientoId, etiquetas: etiquetasCreadas };
      });

      if (!resultadoAlistamiento.duplicada) await logAudit?.(actorId, 'Alistar', 'InventarioBodega', alistamientoId, null, {
        guiaId: guiaId || null, producto, cantidad: total, unidad: esKgSolicitado ? 'kg' : 'cartones', etiquetas: resultadoAlistamiento.etiquetas.map((e: any) => e.codigoUnico),
      });
      res.status(resultadoAlistamiento.duplicada ? 200 : 201).json({ success: true, duplicada: resultadoAlistamiento.duplicada,
        message: resultadoAlistamiento.duplicada ? 'Este alistamiento ya estaba registrado.' : esKgSolicitado ? `${total} kg alistados en etiquetas` : `${total} cartones alistados en galerones`,
        unidad: esKgSolicitado ? 'kg' : 'cartones', etiquetas: resultadoAlistamiento.etiquetas });
    } catch (error: any) {
      httpError(res, error);
    }
  });

  // Logistica Auditoria

}
