import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import * as schema from '../../db/schema';
import { productoCatalogoPara } from '../../lib/kilos';
import { rolesParaUsuario } from '../../lib/role-permissions';

/** Registra salud avícola, alimento, mantenimiento de activos y desperdicio. */
export function registrarRutasActivosGranja(app: any, db: any, requirePermission?: (...args: any[]) => any, logAudit?: (...args: any[]) => Promise<void>) {
  const { vacunaciones, inventario_alimento, consumo_alimento, activos_mantenimiento, ordenes_mantenimiento, desperdicios } = schema;
  // ==================== VACUNACIONES / SALUD AVÍCOLA ====================

  app.get("/api/vacunaciones", requirePermission ? requirePermission(['produccion', 'dashboard'], 'view') : undefined, async (req, res) => {
    try {
      const data = await db.query.vacunaciones.findMany();
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.post("/api/vacunaciones", requirePermission ? requirePermission('produccion', 'create') : undefined, async (req, res) => {
    try {
      const { granjaId, galeronId, loteId, tipoVacuna, proveedor, dosis, metodoAplicacion, fechaProgramada, responsable, observaciones } = req.body;
      if (!granjaId || !tipoVacuna || !fechaProgramada || !responsable) {
        return res.status(400).json({ error: "Faltan datos requeridos de vacunación" });
      }
      const id = crypto.randomUUID();
      await db.insert(vacunaciones).values({
        id, granjaId, galeronId: galeronId || null, loteId: loteId || null,
        tipoVacuna, proveedor: proveedor || null, dosis: dosis || null,
        metodoAplicacion: metodoAplicacion || null, fechaProgramada,
        responsable, estado: 'Programada', observaciones: observaciones || null,
        fechaCreacion: new Date().toISOString()
      });
      await logAudit?.((req as any).usuario?.id, 'Programar', 'Vacunacion', id, null, { granjaId, galeronId: galeronId || null, loteId: loteId || null, tipoVacuna, fechaProgramada, responsable });
      res.status(201).json({ success: true, id });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.put("/api/vacunaciones/:id", requirePermission ? requirePermission('produccion', 'create') : undefined, async (req, res) => {
    try {
      const { id } = req.params;
      const existente = await db.query.vacunaciones.findFirst({ where: eq(vacunaciones.id, id) });
      if (!existente) return res.status(404).json({ error: "Vacunación no encontrada" });
      const { estado, fechaAplicada, reaccionIncidencia, proximaFecha, evidencia } = req.body;
      const updateData: any = {};
      if (estado) updateData.estado = estado;
      if (fechaAplicada) updateData.fechaAplicada = fechaAplicada;
      if (reaccionIncidencia) updateData.reaccionIncidencia = reaccionIncidencia;
      if (proximaFecha) updateData.proximaFecha = proximaFecha;
      if (evidencia) updateData.evidencia = evidencia;
      await db.update(vacunaciones).set(updateData).where(eq(vacunaciones.id, id));
      res.json({ success: true });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get("/api/vacunaciones/alertas", requirePermission ? requirePermission(['produccion', 'dashboard'], 'view') : undefined, async (req, res) => {
    try {
      const todas = await db.query.vacunaciones.findMany();
      const hoy = new Date().toISOString().split('T')[0];
      const proximas = todas.filter(v => v.estado === 'Programada' && v.fechaProgramada <= hoy);
      const vencidas = todas.filter(v => v.estado === 'Programada' && v.fechaProgramada < hoy);
      res.json({ proximas, vencidas, totalProgramadas: todas.filter(v => v.estado === 'Programada').length });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  // ==================== ALIMENTO / SILOS ====================

  app.get('/api/alimento/tipos', requirePermission ? requirePermission('produccion', 'view') : undefined, async (_req: any, res: any) => {
    try {
      const tipos = await db.query.tipos_alimento.findMany();
      return res.json((tipos as any[]).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es')));
    } catch (error: any) { return res.status(500).json({ error: error?.message || 'No se pudo cargar el catálogo de alimentos.' }); }
  });

  app.post('/api/alimento/tipos', requirePermission ? requirePermission('produccion', 'create') : undefined, async (req: any, res: any) => {
    try {
      const usuario = req.usuario;
      const roles = rolesParaUsuario(usuario?.role, usuario?.roles);
      if (!roles.includes('Admin')) return res.status(403).json({ error: 'Solo Administración puede configurar los tipos de alimento.' });
      const nombre = String(req.body?.nombre || '').trim().replace(/\s+/g, ' ');
      if (nombre.length < 2 || nombre.length > 60) return res.status(400).json({ error: 'El nombre debe tener entre 2 y 60 caracteres.' });
      const tipos = await db.query.tipos_alimento.findMany();
      if ((tipos as any[]).some(t => String(t.nombre).toLocaleLowerCase('es') === nombre.toLocaleLowerCase('es'))) return res.status(409).json({ error: 'Ese tipo de alimento ya está registrado.' });
      const id = crypto.randomUUID();
      const creadoEn = new Date().toISOString();
      const tipo = { id, nombre, estado: 'Activo', creadoPor: String(usuario?.id || 'demo'), creadoEn };
      await db.insert(schema.tipos_alimento).values(tipo);
      await logAudit?.(String(usuario?.id || 'demo'), 'Crear', 'TipoAlimento', id, null, tipo);
      return res.status(201).json(tipo);
    } catch (error: any) {
      const duplicate = /unique|duplicate/i.test(String(error?.message || ''));
      return res.status(duplicate ? 409 : 500).json({ error: duplicate ? 'Ese tipo de alimento ya está registrado.' : error?.message || 'No se pudo guardar el tipo de alimento.' });
    }
  });

  app.patch('/api/alimento/tipos/:id', requirePermission ? requirePermission('produccion', 'create') : undefined, async (req: any, res: any) => {
    try {
      const usuario = req.usuario;
      const roles = rolesParaUsuario(usuario?.role, usuario?.roles);
      if (!roles.includes('Admin')) return res.status(403).json({ error: 'Solo Administración puede configurar los tipos de alimento.' });
      const estado = String(req.body?.estado || '');
      if (!['Activo', 'Archivado'].includes(estado)) return res.status(400).json({ error: 'Estado de tipo de alimento inválido.' });
      const actual = await db.query.tipos_alimento.findFirst({ where: eq(schema.tipos_alimento.id, String(req.params.id)) });
      if (!actual) return res.status(404).json({ error: 'No se encontró el tipo de alimento.' });
      await db.update(schema.tipos_alimento).set({ estado }).where(eq(schema.tipos_alimento.id, actual.id));
      const despues = { ...actual, estado };
      await logAudit?.(String(usuario?.id || 'demo'), estado === 'Activo' ? 'Reactivar' : 'Archivar', 'TipoAlimento', actual.id, actual, despues);
      return res.json(despues);
    } catch (error: any) { return res.status(500).json({ error: error?.message || 'No se pudo actualizar el tipo de alimento.' }); }
  });

  // La recepción física genera saldo común de la granja para poder asignarlo
  // después a un galerón. También queda una notificación para revisión administrativa.
  app.post('/api/alimento/recepciones', requirePermission ? requirePermission('produccion', 'create') : undefined, async (req: any, res: any) => {
    try {
      const usuario = req.usuario;
      const roles = rolesParaUsuario(usuario?.role, usuario?.roles);
      if ((!roles.includes('Despachador') && !roles.includes('Admin')) || roles.includes('Comercial')) return res.status(403).json({ error: 'Solo el encargado de galerón o Administración puede reportar una recepción de alimento.' });
      const tipoAlimento = String(req.body?.tipoAlimento || '').trim();
      const cantidadSacos = Number(req.body?.cantidadSacos);
      const granjaId = String(req.body?.granjaId || '').trim();
      const proveedor = String(req.body?.proveedor || '').trim();
      const referencia = String(req.body?.referencia || '').trim();
      const observaciones = String(req.body?.observaciones || '').trim();
      const tipoActivo = await db.query.tipos_alimento.findFirst({ where: and(eq(schema.tipos_alimento.nombre, tipoAlimento), eq(schema.tipos_alimento.estado, 'Activo')) });
      if (!tipoActivo) return res.status(400).json({ error: 'Seleccione un tipo de alimento activo del catálogo.' });
      if (!Number.isSafeInteger(cantidadSacos) || cantidadSacos <= 0) return res.status(400).json({ error: 'Indique la cantidad recibida en sacos completos.' });
      if (!granjaId) return res.status(400).json({ error: 'Seleccione la granja que recibió el alimento.' });
      if (proveedor.length > 160 || referencia.length > 160 || observaciones.length > 500) return res.status(400).json({ error: 'Revise los datos: el proveedor y la referencia aceptan hasta 160 caracteres y la nota hasta 500.' });
      const granja = await db.query.granjas.findFirst({ where: eq(schema.granjas.id, granjaId) });
      if (!granja || granja.estado === 'Archivado') return res.status(404).json({ error: 'La granja seleccionada no está disponible.' });
      const fecha = new Date().toISOString();
      const id = crypto.randomUUID();
      const inventarioAlimentoId = crypto.randomUUID();
      const registradaPorAdmin = roles.includes('Admin');
      const datos = {
        tipoAlimento, cantidadSacos, unidad: 'sacos', granjaId,
        granja: granja.nombre,
        proveedor: proveedor || null, referencia: referencia || null,
        observaciones: observaciones || null,
        reportadoPorNombre: usuario?.name || usuario?.nombre || 'Encargado de galerón',
        inventarioAlimentoId,
        inventarioActualizado: true,
      };
      await db.transaction(async (tx: any) => {
        await tx.insert(inventario_alimento).values({
          id: inventarioAlimentoId, granjaId, tipoAlimento: tipoActivo.nombre,
          proveedor: proveedor || null, loteAlimento: null, siloUbicacion: 'Bodega Alimento',
          cantidadRecibida: cantidadSacos, cantidadActual: cantidadSacos, unidad: 'sacos',
          galeronAsociado: null, loteAvesAsociado: null, fechaIngreso: fecha,
          responsable: String(usuario?.name || usuario?.nombre || 'Encargado de galerón'),
          referenciaDocumentoOrigen: referencia || null, fechaDocumentoOrigen: null,
          montoDocumentoOrigen: null, monedaDocumentoOrigen: null, merma: 0, estado: 'Activo',
        });
        await tx.insert(schema.aprobaciones).values({
          id, tipo: 'RecepcionAlimento', modulo: 'Inventario de alimento', referenciaId: null,
          solicitudUsuario: String(usuario.id),
          descripcion: `Recepción registrada: ${cantidadSacos} sacos de alimento ${tipoActivo.nombre.toLowerCase()} en ${granja.nombre}.`,
          datos: JSON.stringify(datos), estado: registradaPorAdmin ? 'Aprobado' : 'Pendiente',
          aprobadoPor: registradaPorAdmin ? String(usuario.id) : null,
          fechaSolicitud: fecha, fechaResolucion: registradaPorAdmin ? fecha : null,
        });
      });
      const mensaje = registradaPorAdmin
        ? 'Recepción registrada directamente en el stock común por Administración.'
        : 'Recepción registrada en el inventario y enviada a Administración para revisión.';
      await logAudit?.(String(usuario.id), 'RegistrarRecepcion', 'RecepcionAlimento', id, null, datos, mensaje);
      return res.status(201).json({ success: true, id, datos, message: mensaje });
    } catch (error: any) {
      console.error('Error reportando recepción de alimento:', error);
      return res.status(500).json({ error: 'No se pudo enviar la recepción a Administración.' });
    }
  });

  app.get("/api/alimento", requirePermission ? requirePermission(['produccion', 'inventario_bodega'], 'view') : undefined, async (req, res) => {
    try {
      // Recupera recepciones antiguas: antes solo quedaban como solicitudes
      // pendientes y nunca generaban saldo para el asistente de asignación.
      const recepcionesAnteriores = await db.query.aprobaciones.findMany({
        where: and(
          eq(schema.aprobaciones.tipo, 'RecepcionAlimento'),
          inArray(schema.aprobaciones.estado, ['Pendiente', 'Aprobado']),
        ),
      });
      const granjasDisponibles = await db.query.granjas.findMany();
      const granjasPorId = new Map((granjasDisponibles as any[]).map(granja => [String(granja.id), granja]));
      for (const recepcion of recepcionesAnteriores) {
        if (!['Pendiente', 'Aprobado'].includes(recepcion.estado) || !recepcion.datos) continue;
        let datos: any;
        try { datos = JSON.parse(recepcion.datos); } catch { continue; }
        if (datos.inventarioActualizado) continue;
        const granjaId = String(datos.granjaId || '').trim();
        const tipoAlimento = String(datos.tipoAlimento || '').trim();
        const cantidadSacos = Number(datos.cantidadSacos);
        if (!granjaId || !tipoAlimento || !Number.isSafeInteger(cantidadSacos) || cantidadSacos <= 0) continue;
        const granja = granjasPorId.get(granjaId);
        if (!granja || granja.estado === 'Archivado') continue;
        let datosMigrados: any = null;
        await db.transaction(async (tx: any) => {
          const inventarioAlimentoId = crypto.randomUUID();
          const fechaIngreso = new Date().toISOString();
          const nuevosDatos = { ...datos, inventarioAlimentoId, inventarioActualizado: true };
          const actualizada = await tx.update(schema.aprobaciones)
            .set({ datos: JSON.stringify(nuevosDatos) })
            .where(and(
              eq(schema.aprobaciones.id, recepcion.id),
              eq(schema.aprobaciones.estado, recepcion.estado),
              eq(schema.aprobaciones.datos, recepcion.datos),
            ))
            .returning({ id: schema.aprobaciones.id });
          if (!actualizada.length) return;
          await tx.insert(inventario_alimento).values({
            id: inventarioAlimentoId, granjaId, tipoAlimento,
            proveedor: datos.proveedor || null, loteAlimento: null, siloUbicacion: 'Bodega Alimento',
            cantidadRecibida: cantidadSacos, cantidadActual: cantidadSacos, unidad: 'sacos',
            galeronAsociado: null, loteAvesAsociado: null, fechaIngreso,
            responsable: datos.reportadoPorNombre || 'Encargado de galerón',
            referenciaDocumentoOrigen: datos.referencia || null, fechaDocumentoOrigen: null,
            montoDocumentoOrigen: null, monedaDocumentoOrigen: null, merma: 0, estado: 'Activo',
          });
          datosMigrados = nuevosDatos;
        });
        if (datosMigrados) await logAudit?.(recepcion.solicitudUsuario || 'sistema', 'RecuperarRecepcion', 'RecepcionAlimento', recepcion.id, null, datosMigrados, 'Recepción anterior incorporada al stock común de la granja.');
      }
      const data = await db.query.inventario_alimento.findMany();
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.post("/api/alimento", requirePermission ? requirePermission('produccion', 'create') : undefined, async (req, res) => {
    try {
      const usuario = (req as any).usuario;
      if (!rolesParaUsuario(usuario?.role, usuario?.roles).includes('Admin')) return res.status(403).json({ error: 'El ingreso manual de alimento es exclusivo de Administración; use el flujo de recepción para registrar entregas físicas.' });
      const { tipoAlimento, proveedor, loteAlimento, siloUbicacion, cantidadRecibida, unidad, galeronAsociado, loteAvesAsociado, responsable, referenciaDocumentoOrigen, fechaDocumentoOrigen, montoDocumentoOrigen, monedaDocumentoOrigen } = req.body;
      const cantidad = Number(cantidadRecibida);
      if (!tipoAlimento || !Number.isFinite(cantidad) || cantidad <= 0 || !responsable) {
        return res.status(400).json({ error: "Faltan datos requeridos de alimento" });
      }
      const tipoActivo = await db.query.tipos_alimento.findFirst({ where: and(eq(schema.tipos_alimento.nombre, String(tipoAlimento).trim()), eq(schema.tipos_alimento.estado, 'Activo')) });
      if (!tipoActivo) return res.status(400).json({ error: 'Elija un tipo de alimento activo del catálogo de Administración.' });
      if (!['kg', 'sacos'].includes(String(unidad || 'kg'))) return res.status(400).json({ error: 'La unidad del alimento debe ser kg o sacos.' });
      if (unidad === 'sacos' && !Number.isSafeInteger(cantidad)) return res.status(400).json({ error: 'La cantidad de sacos debe ser un número entero.' });
      if ((unidad || 'kg') === 'kg' && Math.abs(cantidad * 1000 - Math.round(cantidad * 1000)) > 0.00001) return res.status(400).json({ error: 'La cantidad en kilos admite hasta tres decimales.' });
      const hayDatosDocumento = Boolean(referenciaDocumentoOrigen || fechaDocumentoOrigen || (montoDocumentoOrigen !== '' && montoDocumentoOrigen != null) || monedaDocumentoOrigen);
      const montoDocumento = montoDocumentoOrigen === '' || montoDocumentoOrigen == null ? null : Number(montoDocumentoOrigen);
      if (hayDatosDocumento && (!String(referenciaDocumentoOrigen || '').trim() || !/^\d{4}-\d{2}-\d{2}$/.test(String(fechaDocumentoOrigen || '')) || !Number.isFinite(montoDocumento) || Number(montoDocumento) < 0 || !/^[A-Z]{3}$/.test(String(monedaDocumentoOrigen || '')))) return res.status(400).json({ error: 'Para guardar el soporte de compra indique referencia, fecha, monto y moneda en el mismo registro.' });
      if (loteAvesAsociado) {
        const lote = await db.query.lotes_aves.findFirst({ where: eq(schema.lotes_aves.id, String(loteAvesAsociado)) });
        if (!lote || (galeronAsociado && lote.galeronId !== galeronAsociado)) return res.status(400).json({ error: 'El lote de aves no corresponde al galerón indicado.' });
      }
      const id = crypto.randomUUID();
      const fechaIngreso = new Date().toISOString();
      const registro = {
          id,
          tipoAlimento, proveedor: proveedor || null, loteAlimento: loteAlimento || null,
        siloUbicacion: siloUbicacion || null, cantidadRecibida: cantidad,
        cantidadActual: cantidad, unidad: unidad || 'kg',
        galeronAsociado: galeronAsociado || null, loteAvesAsociado: loteAvesAsociado || null,
        fechaIngreso, responsable,
        referenciaDocumentoOrigen: String(referenciaDocumentoOrigen || '').trim() || null,
        fechaDocumentoOrigen: fechaDocumentoOrigen || null, montoDocumentoOrigen: montoDocumento,
        monedaDocumentoOrigen: String(monedaDocumentoOrigen || '').trim() || null,
        merma: 0, estado: 'Activo'
      };
      const usuarioId = String(usuario?.id || 'demo');
      await db.transaction(async (tx: any) => {
        await tx.insert(inventario_alimento).values(registro);
        await tx.insert(schema.auditoria).values({
          id: crypto.randomUUID(), usuarioId, accion: 'RegistrarIngresoManualAlimento', modulo: 'InventarioAlimento', referenciaId: id,
          valoresAntes: null, valoresDespues: JSON.stringify(registro),
          motivo: `Ingreso manual de ${cantidad} ${unidad || 'kg'} de ${tipoAlimento}.`, fecha: fechaIngreso,
        });
      });
      res.status(201).json({ success: true, id });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  // Asigna una parte del stock común a un galerón. Los lotes quedan separados
  // por ubicación para que el consumo posterior del galerón descuente su propio saldo.
  app.post('/api/alimento/asignaciones', requirePermission ? requirePermission('produccion', 'create') : undefined, async (req: any, res: any) => {
    try {
      const usuario = req.usuario;
      const roles = rolesParaUsuario(usuario?.role, usuario?.roles);
      if ((!roles.includes('Despachador') && !roles.includes('Admin')) || roles.includes('Comercial')) return res.status(403).json({ error: 'Solo el encargado de galerón o Administración puede asignar alimento.' });
      const inventarioAlimentoId = String(req.body?.inventarioAlimentoId || '').trim();
      const granjaId = String(req.body?.granjaId || '').trim();
      const galeronId = String(req.body?.galeronId || '').trim();
      const cantidad = Number(req.body?.cantidad);
      if (!inventarioAlimentoId || !granjaId || !galeronId || !Number.isFinite(cantidad) || cantidad <= 0) return res.status(400).json({ error: 'Seleccione el alimento, el galerón e indique una cantidad válida.' });

      const resultado = await db.transaction(async (tx: any) => {
        const item = await tx.query.inventario_alimento.findFirst({ where: eq(inventario_alimento.id, inventarioAlimentoId) });
        if (!item || item.estado !== 'Activo' || Number(item.cantidadActual) <= 0 || item.galeronAsociado) throw Object.assign(new Error('Ese alimento ya no está disponible en el stock común. Actualice la pantalla.'), { status: 409 });
        if (item.granjaId && item.granjaId !== granjaId) throw Object.assign(new Error('Ese alimento está registrado para otra granja.'), { status: 409 });
        if (!['kg', 'sacos'].includes(String(item.unidad)) || String(req.body?.unidad || item.unidad) !== item.unidad) throw Object.assign(new Error('La unidad seleccionada no coincide con el inventario.'), { status: 400 });
        if (item.unidad === 'sacos' && !Number.isSafeInteger(cantidad)) throw Object.assign(new Error('La cantidad debe ser un número entero de sacos.'), { status: 400 });
        if (item.unidad === 'kg' && Math.abs(cantidad * 1000 - Math.round(cantidad * 1000)) > 0.00001) throw Object.assign(new Error('La cantidad en kilos admite hasta tres decimales.'), { status: 400 });
        const saldoAntes = Number(item.cantidadActual);
        if (cantidad > saldoAntes + 0.00000001) throw Object.assign(new Error(`Solo hay ${saldoAntes} ${item.unidad} disponibles.`), { status: 409 });
        const cantidadAsignada = Math.min(cantidad, saldoAntes);
        const galeron = await tx.query.galerones.findFirst({ where: eq(schema.galerones.id, galeronId) });
        if (!galeron || galeron.estado === 'Archivado' || galeron.granjaId !== granjaId) throw Object.assign(new Error('El galerón no pertenece a la granja seleccionada.'), { status: 400 });

        const actorId = String(usuario?.id || 'demo');
        const responsable = String(usuario?.name || usuario?.nombre || 'Encargado de galerón');
        const fecha = new Date().toISOString();
        const saldoDespues = Math.max(0, saldoAntes - cantidadAsignada);
        const valoresAntes = { inventarioAlimentoId: item.id, alimento: item.tipoAlimento, loteAlimento: item.loteAlimento || null, ubicacion: item.siloUbicacion || 'Stock común', saldo: saldoAntes, unidad: item.unidad };
        let inventarioDestinoId = item.id;

        if (cantidadAsignada >= saldoAntes) {
          const updated = await tx.update(inventario_alimento)
            .set({ galeronAsociado: galeronId, granjaId, loteAvesAsociado: null })
            .where(and(eq(inventario_alimento.id, item.id), eq(inventario_alimento.cantidadActual, item.cantidadActual), isNull(inventario_alimento.galeronAsociado)))
            .returning({ id: inventario_alimento.id });
          if (!updated.length) throw Object.assign(new Error('El stock cambió mientras se guardaba. Actualice e inténtelo de nuevo.'), { status: 409 });
        } else {
          const updated = await tx.update(inventario_alimento)
            .set({ cantidadActual: saldoDespues, estado: saldoDespues <= 0.0001 ? 'Agotado' : 'Activo' })
            .where(and(eq(inventario_alimento.id, item.id), eq(inventario_alimento.cantidadActual, item.cantidadActual), isNull(inventario_alimento.galeronAsociado)))
            .returning({ id: inventario_alimento.id });
          if (!updated.length) throw Object.assign(new Error('El stock cambió mientras se guardaba. Actualice e inténtelo de nuevo.'), { status: 409 });

          inventarioDestinoId = crypto.randomUUID();
          await tx.insert(inventario_alimento).values({
            id: inventarioDestinoId, granjaId, tipoAlimento: item.tipoAlimento, proveedor: item.proveedor || null,
            loteAlimento: item.loteAlimento || null, siloUbicacion: galeron.nombre,
            cantidadRecibida: cantidadAsignada, cantidadActual: cantidadAsignada, unidad: item.unidad,
            galeronAsociado: galeronId, loteAvesAsociado: null, fechaIngreso: fecha, responsable,
            referenciaDocumentoOrigen: item.referenciaDocumentoOrigen || null,
            fechaDocumentoOrigen: item.fechaDocumentoOrigen || null, montoDocumentoOrigen: null,
            monedaDocumentoOrigen: item.monedaDocumentoOrigen || null, merma: 0, estado: 'Activo',
          });
          await tx.insert(consumo_alimento).values({
            id: crypto.randomUUID(), inventarioAlimentoId: item.id, galeronId,
            loteAvesId: null, cantidadConsumida: cantidadAsignada, unidad: item.unidad, fecha,
            tipoMovimiento: 'Transferencia', responsable,
            observaciones: `Asignado al galerón ${galeron.nombre}; lote destino ${inventarioDestinoId}.`,
          });
        }

        const movimiento = {
          inventarioAlimentoId: item.id, inventarioDestinoId, alimento: item.tipoAlimento,
          loteAlimento: item.loteAlimento || null, granjaId, granja: (await tx.query.granjas.findFirst({ where: eq(schema.granjas.id, granjaId) }))?.nombre || null,
          galeronId, galeron: galeron.nombre, cantidad: cantidadAsignada, unidad: item.unidad,
          saldoAntes, saldoDespues: cantidadAsignada >= saldoAntes ? 0 : saldoDespues,
          responsable, usuarioId: actorId, fecha,
          nota: 'Movimiento interno: no es una compra ni cambia el total disponible de alimento de la empresa.',
        };
        await tx.insert(schema.auditoria).values({
          id: crypto.randomUUID(), usuarioId: actorId, accion: 'AsignarAlimentoGaleron',
          modulo: 'TransferenciaAlimento', referenciaId: item.id,
          valoresAntes: JSON.stringify(valoresAntes), valoresDespues: JSON.stringify(movimiento),
          motivo: `Asignación de ${cantidadAsignada} ${item.unidad} de ${item.tipoAlimento} a ${galeron.nombre}.`, fecha,
        });
        return { inventarioDestinoId, alimento: item.tipoAlimento, galeron: galeron.nombre, cantidad: cantidadAsignada, unidad: item.unidad, saldoComun: movimiento.saldoDespues };
      });
      return res.status(201).json({ success: true, ...resultado });
    } catch (error: any) {
      return res.status(error?.status || 500).json({ error: error?.message || 'No se pudo asignar el alimento.' });
    }
  });

  app.post("/api/alimento/consumo", requirePermission ? requirePermission('produccion', 'create') : undefined, async (req, res) => {
    try {
      const { inventarioAlimentoId, galeronId, loteAvesId, cantidadConsumida, unidad, responsable, observaciones, tipoMovimiento } = req.body;
      const cantidad = Number(cantidadConsumida);
      if (!inventarioAlimentoId || !Number.isFinite(cantidad) || cantidad <= 0 || !responsable) return res.status(400).json({ error: "Seleccione un lote de alimento, indique una cantidad positiva y el responsable." });
      if (!['Consumo', 'Merma'].includes(String(tipoMovimiento || 'Consumo'))) return res.status(400).json({ error: 'Tipo de movimiento de alimento inválido.' });
      if (tipoMovimiento === 'Merma' && !String(observaciones || '').trim()) return res.status(400).json({ error: 'Describa la causa de la merma para conservar evidencia.' });
      const resultado = await db.transaction(async (tx) => {
        const inv = await tx.query.inventario_alimento.findFirst({ where: eq(inventario_alimento.id, String(inventarioAlimentoId)) });
        if (!inv || inv.estado !== 'Activo') throw Object.assign(new Error('El lote de alimento ya no está activo. Actualice la lista.'), { status: 409 });
        const unidadConsumo = String(unidad || inv.unidad);
        if (unidadConsumo !== inv.unidad) throw Object.assign(new Error(`La unidad de consumo (${unidadConsumo}) no coincide con el inventario (${inv.unidad}).`), { status: 400 });
        if (Number(inv.cantidadActual) + 0.0001 < cantidad) throw Object.assign(new Error(`Stock insuficiente. Disponible: ${Number(inv.cantidadActual).toFixed(3)} ${inv.unidad}.`), { status: 409 });
        if (loteAvesId) {
          const lote = await tx.query.lotes_aves.findFirst({ where: eq(schema.lotes_aves.id, String(loteAvesId)) });
          if (!lote || (galeronId && lote.galeronId !== galeronId)) throw Object.assign(new Error('El lote de aves no corresponde al galerón seleccionado.'), { status: 400 });
        }
        const id = crypto.randomUUID();
        const fecha = new Date().toISOString();
        const usuarioId = String((req as any).usuario?.id || 'demo');
        const movimiento = String(tipoMovimiento || 'Consumo');
        const saldoAntes = Number(inv.cantidadActual);
        const saldoNuevo = Math.max(0, saldoAntes - cantidad);
        await tx.insert(consumo_alimento).values({
          id, inventarioAlimentoId,
          galeronId: galeronId || null, loteAvesId: loteAvesId || null,
          cantidadConsumida: cantidad, unidad: unidadConsumo,
          fecha, tipoMovimiento: movimiento, responsable, observaciones: observaciones || null
        });
        const updated = await tx.update(inventario_alimento).set({ cantidadActual: saldoNuevo, estado: saldoNuevo <= 0.0001 ? 'Agotado' : 'Activo' })
          .where(and(eq(inventario_alimento.id, inventarioAlimentoId), eq(inventario_alimento.cantidadActual, inv.cantidadActual), eq(inventario_alimento.estado, 'Activo')))
          .returning({ id: inventario_alimento.id });
        if (!updated.length) throw Object.assign(new Error('El saldo cambió mientras se registraba. Actualice la lista e inténtelo de nuevo.'), { status: 409 });
        const valoresAntes = { inventarioAlimentoId, saldo: saldoAntes, unidad: inv.unidad, estado: inv.estado };
        const valoresDespues = { inventarioAlimentoId, movimientoId: id, cantidad, saldo: saldoNuevo, unidad: inv.unidad, estado: saldoNuevo <= 0.0001 ? 'Agotado' : 'Activo', tipoMovimiento: movimiento, galeronId: galeronId || null, loteAvesId: loteAvesId || null, responsable, usuarioId, observaciones: observaciones || null };
        await tx.insert(schema.auditoria).values({
          id: crypto.randomUUID(), usuarioId, accion: movimiento === 'Merma' ? 'RegistrarMermaAlimento' : 'RegistrarConsumoAlimento',
          modulo: 'ConsumoAlimento', referenciaId: id, valoresAntes: JSON.stringify(valoresAntes),
          valoresDespues: JSON.stringify(valoresDespues), motivo: String(observaciones || '').trim() || `${movimiento}: ${cantidad} ${inv.unidad}.`, fecha,
        });
        return { id, saldoAntes, saldoNuevo, unidad: inv.unidad, usuarioId };
      });
      res.status(201).json({ success: true, ...resultado });
    } catch (error: any) { res.status(error?.status || 500).json({ error: error.message }); }
  });

  app.get("/api/alimento/consumo", requirePermission ? requirePermission(['produccion', 'dashboard'], 'view') : undefined, async (req, res) => {
    try {
      const data = await db.query.consumo_alimento.findMany();
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get("/api/alimento/alertas", requirePermission ? requirePermission(['produccion', 'dashboard'], 'view') : undefined, async (req, res) => {
    try {
      const data = await db.query.inventario_alimento.findMany();
      const bajoInventario = data.filter(i => i.cantidadActual < i.cantidadRecibida * 0.2 && i.estado === 'Activo');
      res.json({ bajoInventario, totalSilos: data.length });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/alimento/f3-integridad', requirePermission ? requirePermission(['produccion', 'granjas_admin'], 'view') : undefined, async (_req, res) => {
    try {
      const [inventarios, consumos, lotes, galerones, transferencias, ajustes] = await Promise.all([db.query.inventario_alimento.findMany(), db.query.consumo_alimento.findMany(), db.query.lotes_aves.findMany(), db.query.galerones.findMany(), db.query.auditoria.findMany({ where: eq(schema.auditoria.modulo, 'TransferenciaAlimento') }), db.query.auditoria.findMany({ where: eq(schema.auditoria.modulo, 'AjusteAlimento') })]);
      const inventariosTransferidos = new Set<string>();
      for (const row of transferencias as any[]) { try { const movimiento = JSON.parse(row.valoresDespues || '{}'); if (movimiento.inventarioDestinoId && movimiento.inventarioDestinoId !== movimiento.inventarioAlimentoId) inventariosTransferidos.add(String(movimiento.inventarioDestinoId)); } catch { /* conservar el registro pendiente de revisión */ } }
      const consumoPorInventario = new Map<string, number>();
      for (const c of consumos as any[]) if (c.inventarioAlimentoId) consumoPorInventario.set(c.inventarioAlimentoId, (consumoPorInventario.get(c.inventarioAlimentoId) || 0) + Number(c.cantidadConsumida || 0));
      const lotesMap = new Map((lotes as any[]).map(l => [l.id, l])); const galeronesMap = new Map((galerones as any[]).map(g => [g.id, g]));
      const mermaPorInventario = new Map<string, number>();
      for (const c of consumos as any[]) if (c.inventarioAlimentoId && c.tipoMovimiento === 'Merma') mermaPorInventario.set(c.inventarioAlimentoId, (mermaPorInventario.get(c.inventarioAlimentoId) || 0) + Number(c.cantidadConsumida || 0));
      const transferenciaPorInventario = new Map<string, number>();
      for (const c of consumos as any[]) if (c.inventarioAlimentoId && c.tipoMovimiento === 'Transferencia') transferenciaPorInventario.set(c.inventarioAlimentoId, (transferenciaPorInventario.get(c.inventarioAlimentoId) || 0) + Number(c.cantidadConsumida || 0));
      const ajustePorInventario = new Map<string, number>();
      for (const fila of ajustes as any[]) {
        try {
          const valores = JSON.parse(fila.valoresDespues || '{}');
          if (valores.inventarioAlimentoId) ajustePorInventario.set(String(valores.inventarioAlimentoId), (ajustePorInventario.get(String(valores.inventarioAlimentoId)) || 0) + Number(valores.variacion || 0));
        } catch { /* una fila de auditoría inválida no debe ocultar el resto del inventario */ }
      }
      const diferenciasStock = (inventarios as any[]).map(i => { const consumido = consumoPorInventario.get(i.id) || 0; const merma = mermaPorInventario.get(i.id) || 0; const transferido = transferenciaPorInventario.get(i.id) || 0; const ajusteAutorizado = ajustePorInventario.get(i.id) || 0; const esperado = Number(i.cantidadRecibida) - consumido + ajusteAutorizado; const actual = Number(i.cantidadActual); return { id: i.id, tipoAlimento: i.tipoAlimento, loteAlimento: i.loteAlimento || null, ubicacion: i.siloUbicacion || null, unidad: i.unidad, recibido: Number(i.cantidadRecibida), consumoRegistrado: consumido - merma - transferido, transferido, mermaRegistrada: merma, ajustesAutorizados: ajusteAutorizado, saldoEsperado: Math.round(esperado * 1000) / 1000, saldoActual: actual, diferencia: Math.round((actual - esperado) * 1000) / 1000, referenciaDocumentoOrigen: i.referenciaDocumentoOrigen || null, fechaDocumentoOrigen: i.fechaDocumentoOrigen || null, montoDocumentoOrigen: i.montoDocumentoOrigen == null ? null : Number(i.montoDocumentoOrigen), monedaDocumentoOrigen: i.monedaDocumentoOrigen || null, estado: Math.abs(actual - esperado) < 0.001 ? 'Conciliado' : 'Revisar' }; });
      const pendientes = (inventarios as any[]).flatMap(i => [{ falta: !i.proveedor ? 'Proveedor no registrado' : null }, { falta: !i.loteAlimento ? 'Lote del proveedor no registrado' : null }, { falta: !i.siloUbicacion ? 'Ubicación/silo no registrado' : null }, { falta: !i.loteAvesAsociado && !i.galeronAsociado ? 'Ingreso no asignado a galerón/lote (puede ser stock común)' : null }, { falta: !i.referenciaDocumentoOrigen || !i.monedaDocumentoOrigen || (!inventariosTransferidos.has(i.id) && i.montoDocumentoOrigen == null) ? 'Falta capturar el soporte/monto del documento de compra' : null }].filter(x => x.falta).map(x => ({ tipo: i.tipoAlimento, inventarioId: i.id, loteAlimento: i.loteAlimento || null, detalle: x.falta })));
      const consumosSinDimension = (consumos as any[]).filter(c => c.tipoMovimiento !== 'Transferencia' && (!c.galeronId || !c.loteAvesId || (c.loteAvesId && !lotesMap.has(c.loteAvesId)) || (c.galeronId && !galeronesMap.has(c.galeronId)))).map(c => ({ id: c.id, fecha: c.fecha, cantidad: Number(c.cantidadConsumida), unidad: c.unidad, responsable: c.responsable, galeronId: c.galeronId || null, loteAvesId: c.loteAvesId || null, estado: 'Completar o revisar asignación de granja/lote' }));
      res.json({ generadoEn: new Date().toISOString(), resumen: { lotesAlimento: diferenciasStock.length, saldosConciliados: diferenciasStock.filter(i => i.estado === 'Conciliado').length, saldosConDiferencia: diferenciasStock.filter(i => i.estado !== 'Conciliado').length, ingresosConDatosTrazabilidadPendientes: pendientes.length, consumosSinAsignacionCompleta: consumosSinDimension.length, sinDocumentoCompra: (inventarios as any[]).filter(i => !inventariosTransferidos.has(i.id) && (i.montoDocumentoOrigen == null || !i.referenciaDocumentoOrigen || !i.monedaDocumentoOrigen)).length }, saldos: diferenciasStock, pendientes, consumosSinDimension, lotesAves: (lotes as any[]).map(l => ({ id: l.id, galeron: galeronesMap.get(l.galeronId)?.nombre || null, lineaGenetica: l.linea_genetica, cantidadInicial: Number(l.cantidad_inicial), fechaIngreso: l.fecha_ingreso, estado: l.estado, nota: 'Saldo operativo; no equivale a conteo vivo ni valoración contable.' })), limitaciones: ['La conciliación reconcilia recibido − consumo, transferencias, mermas y ajustes administrativos auditados.', 'El importe de factura se conserva como fuente; no se asigna automáticamente como costo de inventario ni de producción.', 'Los lotes y galerones son dimensiones operativas; no representan valoración de activo biológico.'] });
    } catch (error: any) { res.status(500).json({ error: error.message || 'No se pudo revisar la integridad de alimento y producción.' }); }
  });

  // Read-only physical counts are retained in the audit log; they never
  // silently overwrite a book/operational quantity.
  app.get('/api/alimento/conteos', requirePermission ? requirePermission(['produccion', 'granjas_admin'], 'view') : undefined, async (_req, res) => {
    try {
      const rows = await db.query.auditoria.findMany({ where: eq(schema.auditoria.modulo, 'ConteoAlimento') });
      res.json((rows as any[]).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).map(r => ({ id: r.id, usuarioId: r.usuarioId, fecha: r.fecha, motivo: r.motivo, antes: r.valoresAntes ? JSON.parse(r.valoresAntes) : null, conteo: r.valoresDespues ? JSON.parse(r.valoresDespues) : null })));
    } catch (error: any) { res.status(500).json({ error: error.message || 'No se pudieron cargar los conteos físicos.' }); }
  });

  app.post('/api/alimento/conteos', requirePermission ? requirePermission('produccion', 'create') : undefined, async (req: any, res: any) => {
    try {
      const { inventarioAlimentoId, cantidadFisica, responsable, observaciones } = req.body || {};
      const cantidad = Number(cantidadFisica);
      if (!inventarioAlimentoId || !Number.isFinite(cantidad) || cantidad < 0 || !String(responsable || '').trim() || !String(observaciones || '').trim()) return res.status(400).json({ error: 'Seleccione un lote, indique una cantidad física válida, responsable y motivo/observación.' });
      const usuario = req.usuario;
      const usuarioId = String(usuario?.id || 'demo');
      const esAdmin = rolesParaUsuario(usuario?.role, usuario?.roles).includes('Admin');
      const aplicarAjuste = req.body?.aplicarAjuste === true;
      const motivoAjuste = String(req.body?.motivoAjuste || '').trim();
      if (aplicarAjuste && !esAdmin) return res.status(403).json({ error: 'Solo Administración puede aplicar un ajuste de inventario.' });
      if (aplicarAjuste && !motivoAjuste) return res.status(400).json({ error: 'Explique el motivo del ajuste para conservar la auditoría.' });
      const inventory = await db.query.inventario_alimento.findFirst({ where: eq(inventario_alimento.id, String(inventarioAlimentoId)) });
      if (!inventory) return res.status(404).json({ error: 'El lote de alimento ya no existe.' });
      if (inventory.unidad === 'sacos' && !Number.isSafeInteger(cantidad)) return res.status(400).json({ error: 'El conteo de sacos debe ser un número entero.' });
      if (inventory.unidad === 'kg' && Math.abs(cantidad * 1000 - Math.round(cantidad * 1000)) > 0.00001) return res.status(400).json({ error: 'El conteo en kilos admite hasta tres decimales.' });
      const difference = Math.round((cantidad - Number(inventory.cantidadActual)) * 1000) / 1000;
      const fecha = new Date().toISOString();
      const conteoId = crypto.randomUUID();
      const valuesBefore = { inventarioAlimentoId, cantidadSistema: Number(inventory.cantidadActual), unidad: inventory.unidad, loteAlimento: inventory.loteAlimento, ubicacion: inventory.siloUbicacion };
      const valuesAfter = { inventarioAlimentoId, cantidadFisica: cantidad, diferencia: difference, unidad: inventory.unidad, responsable: String(responsable).trim(), usuarioId, observaciones: String(observaciones).trim(), requiereInvestigacion: Math.abs(difference) > 0.001, ajusteAplicado: aplicarAjuste && Math.abs(difference) > 0.001 };
      await db.transaction(async (tx: any) => {
        if (aplicarAjuste && Math.abs(difference) > 0.001) {
          const updated = await tx.update(inventario_alimento)
            .set({ cantidadActual: cantidad, estado: cantidad <= 0.0001 ? 'Agotado' : 'Activo' })
            .where(and(eq(inventario_alimento.id, inventory.id), eq(inventario_alimento.cantidadActual, inventory.cantidadActual)))
            .returning({ id: inventario_alimento.id });
          if (!updated.length) throw Object.assign(new Error('El inventario cambió mientras se guardaba el ajuste. Actualice y vuelva a contar.'), { status: 409 });
        }
        await tx.insert(schema.auditoria).values({ id: conteoId, usuarioId, accion: 'RegistrarConteoFisico', modulo: 'ConteoAlimento', referenciaId: inventory.id, valoresAntes: JSON.stringify(valuesBefore), valoresDespues: JSON.stringify({ ...valuesAfter, id: conteoId }), motivo: valuesAfter.observaciones, fecha });
        if (aplicarAjuste && Math.abs(difference) > 0.001) {
          const ajuste = { inventarioAlimentoId: inventory.id, conteoId, cantidadAnterior: Number(inventory.cantidadActual), cantidadFisica: cantidad, variacion: difference, unidad: inventory.unidad, responsable: String(responsable).trim(), usuarioId, motivo: motivoAjuste, fecha };
          await tx.insert(schema.auditoria).values({ id: crypto.randomUUID(), usuarioId, accion: 'AjustarInventarioPorConteo', modulo: 'AjusteAlimento', referenciaId: inventory.id, valoresAntes: JSON.stringify(valuesBefore), valoresDespues: JSON.stringify(ajuste), motivo: motivoAjuste, fecha });
        }
      });
      res.status(201).json({ success: true, id: conteoId, ...valuesAfter });
    } catch (error: any) { res.status(error?.status || 500).json({ error: error.message || 'No se pudo registrar el conteo físico.' }); }
  });

  app.get('/api/alimento/transferencias', requirePermission ? requirePermission(['produccion', 'granjas_admin'], 'view') : undefined, async (_req: any, res: any) => {
    try {
      const rows = await db.query.auditoria.findMany({ where: eq(schema.auditoria.modulo, 'TransferenciaAlimento') });
      res.json((rows as any[]).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).map(r => ({ id: r.id, usuarioId: r.usuarioId, fecha: r.fecha, motivo: r.motivo, traslado: r.valoresDespues ? JSON.parse(r.valoresDespues) : null })));
    } catch (error: any) { res.status(500).json({ error: error.message || 'No se pudo cargar el historial de traslados.' }); }
  });

  app.get('/api/alimento/auditoria', requirePermission ? requirePermission('auditoria', 'view') : undefined, async (_req: any, res: any) => {
    try {
      const modulos = ['TipoAlimento', 'RecepcionAlimento', 'InventarioAlimento', 'TransferenciaAlimento', 'ConsumoAlimento', 'ConteoAlimento', 'AjusteAlimento'];
      const rows = await db.query.auditoria.findMany({ where: inArray(schema.auditoria.modulo, modulos) });
      const parseSnapshot = (value: string | null | undefined) => {
        if (!value) return null;
        try { return JSON.parse(value); } catch { return { error: 'Snapshot de auditoría dañado', valorOriginal: value }; }
      };
      res.json((rows as any[]).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).map(row => ({
        id: row.id, usuarioId: row.usuarioId, accion: row.accion, modulo: row.modulo, referenciaId: row.referenciaId,
        fecha: row.fecha, motivo: row.motivo,
        antes: parseSnapshot(row.valoresAntes),
        despues: parseSnapshot(row.valoresDespues),
      })));
    } catch (error: any) { res.status(500).json({ error: error?.message || 'No se pudo cargar la auditoría de alimento.' }); }
  });

  // A stock lot currently represents one location; this first release moves
  // its full remaining balance and records the before/after snapshot.
  app.post('/api/alimento/transferencias', requirePermission ? requirePermission('produccion', 'create') : undefined, async (req: any, res: any) => {
    try {
      const { inventarioAlimentoId, ubicacionDestino, responsable, observaciones } = req.body || {};
      if (!inventarioAlimentoId || !String(ubicacionDestino || '').trim() || !String(responsable || '').trim()) return res.status(400).json({ error: 'Seleccione el lote y destino, e indique responsable.' });
      const result = await db.transaction(async (tx: any) => {
        const item = await tx.query.inventario_alimento.findFirst({ where: eq(inventario_alimento.id, String(inventarioAlimentoId)) });
        if (!item || item.estado !== 'Activo' || Number(item.cantidadActual) <= 0) throw Object.assign(new Error('El lote no tiene saldo activo para trasladar.'), { status: 409 });
        if (!item.siloUbicacion || String(item.siloUbicacion) === String(ubicacionDestino)) throw Object.assign(new Error('El destino debe ser distinto de la ubicación actual.'), { status: 400 });
        const actorId = req.usuario?.id || 'demo'; const fecha = new Date().toISOString();
        const before = { inventarioAlimentoId: item.id, alimento: item.tipoAlimento, loteAlimento: item.loteAlimento, origen: item.siloUbicacion, saldoTrasladado: Number(item.cantidadActual), unidad: item.unidad };
        const traslado = { ...before, destino: String(ubicacionDestino).trim(), responsable: String(responsable).trim(), usuarioId: actorId, observaciones: String(observaciones || '').trim() || null, fecha, nota: 'Traslado del saldo completo del registro de lote; no cambia la cantidad total ni el valor contable.' };
        const changed = await tx.update(inventario_alimento).set({ siloUbicacion: traslado.destino }).where(and(eq(inventario_alimento.id, item.id), eq(inventario_alimento.siloUbicacion, item.siloUbicacion))).returning({ id: inventario_alimento.id });
        if (!changed.length) throw Object.assign(new Error('La ubicación cambió desde que abrió el formulario. Actualice e intente de nuevo.'), { status: 409 });
        await tx.insert(schema.auditoria).values({ id: crypto.randomUUID(), usuarioId: actorId, accion: 'TrasladarLote', modulo: 'TransferenciaAlimento', referenciaId: item.id, valoresAntes: JSON.stringify(before), valoresDespues: JSON.stringify(traslado), motivo: traslado.observaciones || `Traslado ${before.origen} → ${traslado.destino}`, fecha });
        return traslado;
      });
      res.status(201).json({ success: true, traslado: result });
    } catch (error: any) { res.status(error?.status || 500).json({ error: error.message || 'No se pudo registrar el traslado.' }); }
  });

  // ==================== MANTENIMIENTO MEJORADO ====================

  app.get("/api/activos", requirePermission ? requirePermission('granjas_admin', 'view') : undefined, async (req, res) => {
    try {
      const data = await db.query.activos_mantenimiento.findMany();
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.post("/api/activos", requirePermission ? requirePermission('granjas_admin', 'create') : undefined, async (req, res) => {
    try {
      const { nombre, tipo, granjaId, galeronId, ubicacion, responsable } = req.body;
      if (!nombre || !tipo) return res.status(400).json({ error: "Faltan datos del activo" });
      const id = crypto.randomUUID();
      await db.insert(activos_mantenimiento).values({
        id, nombre, tipo, granjaId: granjaId || null, galeronId: galeronId || null,
        ubicacion: ubicacion || null, estado: 'Operativo', responsable: responsable || null
      });
      if (logAudit) await logAudit(req.usuario?.id || 'demo', 'crear', 'activos_mantenimiento', id, null, { nombre, tipo, granjaId, galeronId, ubicacion, responsable });
      res.status(201).json({ success: true, id });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.put("/api/activos/:id", requirePermission ? requirePermission('granjas_admin', 'create') : undefined, async (req, res) => {
    try {
      const { id } = req.params;
      const existente = await db.query.activos_mantenimiento.findFirst({ where: eq(activos_mantenimiento.id, id) });
      if (!existente) return res.status(404).json({ error: 'Activo no encontrado' });
      const { nombre, tipo, granjaId, galeronId, ubicacion, responsable, estado } = req.body;
      const estadosPermitidos = ['Operativo', 'En Mantenimiento', 'Inactivo'];
      if (estado !== undefined && !estadosPermitidos.includes(estado)) return res.status(400).json({ error: 'Estado de activo inválido' });
      const cambios: any = {};
      if (nombre !== undefined) cambios.nombre = String(nombre).trim();
      if (tipo !== undefined) cambios.tipo = String(tipo).trim();
      if (granjaId !== undefined) cambios.granjaId = granjaId || null;
      if (galeronId !== undefined) cambios.galeronId = galeronId || null;
      if (ubicacion !== undefined) cambios.ubicacion = ubicacion || null;
      if (responsable !== undefined) cambios.responsable = responsable || null;
      if (estado !== undefined) cambios.estado = estado;
      if (cambios.nombre === '') return res.status(400).json({ error: 'El nombre es obligatorio' });
      await db.update(activos_mantenimiento).set(cambios).where(eq(activos_mantenimiento.id, id));
      if (logAudit) await logAudit(req.usuario?.id || 'demo', estado === 'Inactivo' ? 'archivar' : 'actualizar', 'activos_mantenimiento', id, existente, cambios);
      res.json({ success: true });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get("/api/ordenes-mantenimiento", requirePermission ? requirePermission('granjas_admin', 'view') : undefined, async (req, res) => {
    try {
      const data = await db.query.ordenes_mantenimiento.findMany();
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  /**
   * `insumosUsados` y `checklist` son columnas TEXT que guardan JSON (el esquema lo
   * dice en el comentario), pero se insertaban tal cual venían. Si el cliente manda
   * el array que la columna describe —`[{ item, ok }]`— el bind lo convertía a
   * `"[object Object]"` y la consulta fallaba con un 500 que no tenía nada que ver
   * con el mantenimiento. Aquí se normaliza: array → texto JSON, texto → texto.
   *
   * Devuelve `null` para lo que no viene, para no pisar con un `"null"` en
   * texto lo que el `|| null` de antes dejaba en NULL.
   */
  const comoJson = (valor: unknown): string | null => {
    if (valor === undefined || valor === null) return null;
    if (typeof valor === 'string') return valor;
    return JSON.stringify(valor);
  };

  /**
   * Lo que `comoJson` sabe guardar sin dejar basura: texto, o el array que la
   * columna describe. Un objeto suelto o un número también se serializarían sin
   * quejarse, pero no hay código que los vuelva a leer, así que se rechazan con
   * 400 en vez de quedar guardados como texto que nadie puede interpretar.
   */
  const jsonValido = (valor: unknown): boolean =>
    valor === undefined || valor === null || typeof valor === 'string' || Array.isArray(valor);

  app.post("/api/ordenes-mantenimiento", requirePermission ? requirePermission('produccion', 'create') : undefined, async (req, res) => {
    try {
      const { activoId, tipo, fechaProgramada, responsable, insumosUsados, costo, observaciones, checklist } = req.body;
      if (!activoId || !tipo || !fechaProgramada || !responsable) {
        return res.status(400).json({ error: "Faltan datos de orden de mantenimiento" });
      }
      if (!jsonValido(insumosUsados) || !jsonValido(checklist)) {
        return res.status(400).json({ error: "insumosUsados y checklist deben ser un array o un texto" });
      }
      const id = crypto.randomUUID();
      await db.insert(ordenes_mantenimiento).values({
        id, activoId, tipo, fechaProgramada, responsable, estado: 'Pendiente',
        insumosUsados: comoJson(insumosUsados), costo: Number(costo) || 0,
        observaciones: observaciones || null, checklist: comoJson(checklist)
      });
      res.status(201).json({ success: true, id });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.put("/api/ordenes-mantenimiento/:id", requirePermission ? requirePermission('produccion', 'create') : undefined, async (req, res) => {
    try {
      const { id } = req.params;
      const existente = await db.query.ordenes_mantenimiento.findFirst({ where: eq(ordenes_mantenimiento.id, id) });
      if (!existente) return res.status(404).json({ error: "Orden de mantenimiento no encontrada" });
      const { estado, fechaEjecutada, costo, observaciones, proximaFecha, insumosUsados } = req.body;
      if (!jsonValido(insumosUsados)) {
        return res.status(400).json({ error: "insumosUsados debe ser un array o un texto" });
      }
      const updateData: any = {};
      if (estado) updateData.estado = estado;
      if (fechaEjecutada) updateData.fechaEjecutada = fechaEjecutada;
      if (costo !== undefined) updateData.costo = Number(costo);
      if (observaciones) updateData.observaciones = observaciones;
      if (proximaFecha) updateData.proximaFecha = proximaFecha;
      if (insumosUsados !== undefined) updateData.insumosUsados = comoJson(insumosUsados);
      await db.update(ordenes_mantenimiento).set(updateData).where(eq(ordenes_mantenimiento.id, id));
      res.json({ success: true });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get("/api/ordenes-mantenimiento/alertas", requirePermission ? requirePermission(['granjas_admin', 'dashboard'], 'view') : undefined, async (req, res) => {
    try {
      const todas = await db.query.ordenes_mantenimiento.findMany();
      const hoy = new Date().toISOString().split('T')[0];
      const vencidas = todas.filter(o => o.estado === 'Pendiente' && o.fechaProgramada < hoy);
      const proximas = todas.filter(o => o.estado === 'Pendiente' && o.fechaProgramada >= hoy && o.fechaProgramada <= new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0]);
      res.json({ vencidas, proximas, totalPendientes: todas.filter(o => o.estado === 'Pendiente').length });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  // ==================== DESPERDICIO / MERMA ====================

  app.get("/api/desperdicios", requirePermission ? requirePermission(['desperdicios', 'reportes'], 'view') : undefined, async (req, res) => {
    try {
      const data = await db.query.desperdicios.findMany();
      res.json(data);
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.post("/api/desperdicios", requirePermission ? requirePermission('desperdicios', 'create') : undefined, async (req, res) => {
    try {
      const { origen, producto, etiquetaId, lote, cantidad, unidad = 'cartones', peso, motivo, responsable, evidencia, aprobacion, impactoFinanciero, observaciones, rutaId, guiaId, camionId, vendedorId } = req.body;
      const cantidadOriginal = Number(cantidad);
      if (!origen || !producto || !Number.isFinite(cantidadOriginal) || cantidadOriginal <= 0 || !motivo || !responsable) {
        return res.status(400).json({ error: "Faltan datos del desperdicio" });
      }
      if (guiaId && ['Ruta', 'Camion', 'Camión'].includes(String(origen))) {
        return res.status(409).json({ error: 'La merma de ruta debe registrarse con guía y etiqueta en /api/logistica/merma para descontar la custodia correctamente.' });
      }
      if (!['cartones', 'kg'].includes(String(unidad))) return res.status(400).json({ error: 'La unidad de merma debe ser cartones o kg' });
      let factorKgPorCarton: number | null = null;
      let cantidadCartones: number | null = unidad === 'cartones' ? cantidadOriginal : null;
      if (unidad === 'kg') {
        const catalogo = await db.query.productosCatalogo.findMany();
        const item = productoCatalogoPara(producto, catalogo);
        const factor = item?.unidad === 'cartones' ? Number(item.kgPorCarton) : 0;
        if (Number.isFinite(factor) && factor > 0) {
          factorKgPorCarton = factor;
          cantidadCartones = cantidadOriginal / factor;
        }
      }
      const id = crypto.randomUUID();
      await db.insert(desperdicios).values({
        id, origen, producto, etiquetaId: etiquetaId || null, lote: lote || null,
        cantidad: cantidadOriginal, unidad, factorKgPorCarton, cantidadCartones, peso: peso ? Number(peso) : null,
        motivo, responsable, registradoPor: req.usuario?.id ? String(req.usuario.id) : (req.headers['x-user-id'] ? String(req.headers['x-user-id']) : null), evidencia: evidencia || null, aprobacion: aprobacion || null,
        impactoFinanciero: Number(impactoFinanciero) || 0,
        fecha: new Date().toISOString(), observaciones: observaciones || null,
        rutaId: rutaId || null, guiaId: guiaId || null, camionId: camionId || null, vendedorId: vendedorId || null
      });
      await logAudit?.(req.usuario?.id || req.headers['x-user-id'] || 'demo', 'Registrar', 'Desperdicio', id, null, { origen, producto, lote: lote || null, cantidad: cantidadOriginal, unidad, motivo, responsable, evidencia: evidencia || null, aprobacion: aprobacion || null, rutaId: rutaId || null, guiaId: guiaId || null }, observaciones || motivo);
      res.status(201).json({ success: true, id });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get("/api/desperdicios/resumen", requirePermission ? requirePermission(['desperdicios', 'reportes'], 'view') : undefined, async (req, res) => {
    try {
      // Ventana de la última jornada (7 días): hoy más los últimos 6 días
      const inicioHoy = new Date(new Date().toISOString().split('T')[0]).getTime();
      const hace7Dias = new Date(inicioHoy - 6 * 24 * 60 * 60 * 1000).toISOString();
      const ventanaData = await db.query.desperdicios.findMany({ where: gte(desperdicios.fecha, hace7Dias) });
      const porOrigen = ventanaData.reduce((acc, d) => {
        acc[d.origen] = (acc[d.origen] || 0) + d.cantidad;
        return acc;
      }, {} as Record<string, number>);
      const impactoTotal = ventanaData.reduce((acc, d) => acc + Number(d.impactoFinanciero), 0);
      res.json({ porOrigen, impactoTotal, totalRegistros: ventanaData.length });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

  app.get("/api/desperdicios/patrones", requirePermission ? requirePermission(['desperdicios', 'reportes'], 'view') : undefined, async (req, res) => {
    try {
      const fechaInicio = req.query.fechaInicio as string;
      const fechaFin = req.query.fechaFin as string;
      const filtrosFecha = [] as any[];
      if (fechaInicio) filtrosFecha.push(gte(desperdicios.fecha, fechaInicio));
      if (fechaFin) filtrosFecha.push(lte(desperdicios.fecha, /^\d{4}-\d{2}-\d{2}$/.test(fechaFin) ? `${fechaFin}T23:59:59.999Z` : fechaFin));
      const guiasData = await db.query.guias_despacho.findMany(filtrosFecha.length ? { where: and(...[
        ...(fechaInicio ? [gte(schema.guias_despacho.fecha, fechaInicio)] : []),
        ...(fechaFin ? [lte(schema.guias_despacho.fecha, /^\d{4}-\d{2}-\d{2}$/.test(fechaFin) ? `${fechaFin}T23:59:59.999Z` : fechaFin)] : []),
      ]) } : {});
      const idsGuias = guiasData.map((g: any) => g.id);
      const [todos, usersData, rutasData, camionesData, ventasData] = await Promise.all([
        db.query.desperdicios.findMany(filtrosFecha.length ? { where: and(...filtrosFecha) } : {}),
        db.query.users.findMany(),
        db.query.rutas.findMany(),
        db.query.camiones.findMany(),
        idsGuias.length ? db.query.ventas_ruta.findMany({ where: inArray(schema.ventas_ruta.guiaId, idsGuias) }).catch(() => []) : Promise.resolve([]),
      ]);

      const filtrados = todos;
      const usuariosPorId = new Map<string, any>(usersData.map((u: any) => [u.id, u]));
      const rutasPorId = new Map<string, any>(rutasData.map((r: any) => [r.id, r]));
      const camionesPorId = new Map<string, any>(camionesData.map((c: any) => [c.id, c]));
      const guiasPorId = new Map<string, any>(guiasData.map((g: any) => [g.id, g]));
      const ventasPorGuia = new Map<string, any[]>();
      for (const venta of ventasData as any[]) {
        if (!venta.guiaId) continue;
        const grupo = ventasPorGuia.get(venta.guiaId);
        if (grupo) grupo.push(venta); else ventasPorGuia.set(venta.guiaId, [venta]);
      }

      const userName = (id: string | null | undefined) => {
        if (!id) return 'Sin asignar';
        const u = usuariosPorId.get(id);
        return u ? u.name : id;
      };
      const rutaNombre = (id: string | null | undefined) => {
        if (!id) return 'Sin ruta';
        const r = rutasPorId.get(id);
        return r ? r.nombre : id;
      };
      const camionNombre = (id: string | null | undefined) => {
        if (!id) return null;
        const c = camionesPorId.get(id);
        return c ? c.nombre : null;
      };

      // Mapa guía → ruta/vendedor (para registrar histórico que no trae los campos)
      const withRuta = filtrados.map((d: any) => ({
        ...d,
        rutaId: d.rutaId || d.guiaId ? guiasPorId.get(d.guiaId)?.rutaId || null : null
      }));

      // Ranking por ruta
      const porRutaAcc: Record<string, any> = {};
      for (const d of withRuta) {
        const key = d.rutaId || 'SIN_RUTA';
        if (!porRutaAcc[key]) porRutaAcc[key] = { rutaId: d.rutaId || null, ruta: rutaNombre(d.rutaId), cartones: 0, impacto: 0, registros: 0, motivos: {} as Record<string, number>, vendedores: new Set<string>(), camiones: new Set<string>() };
        const item = porRutaAcc[key];
        item.cartones += Number(d.cantidad);
        item.impacto += Number(d.impactoFinanciero);
        item.registros += 1;
        item.motivos[d.motivo] = (item.motivos[d.motivo] || 0) + Number(d.cantidad);
        if (d.vendedorId) item.vendedores.add(userName(d.vendedorId));
        const cn = camionNombre(d.camionId);
        if (cn) item.camiones.add(cn);
      }
      // Complementar vendedores reales de la ruta desde las ventas (guía → ruta)
      for (const guia of guiasData as any[]) {
        const rutaKey = guia.rutaId || 'SIN_RUTA';
        if (!porRutaAcc[rutaKey]) {
          porRutaAcc[rutaKey] = { rutaId: guia.rutaId || null, ruta: rutaNombre(guia.rutaId), cartones: 0, impacto: 0, registros: 0, motivos: {}, vendedores: new Set<string>(), camiones: new Set<string>() };
        }
        for (const v of ventasPorGuia.get(guia.id) || []) {
          if (v.estado === 'Anulada') continue;
          if (v.vendedorId) porRutaAcc[rutaKey].vendedores.add(userName(v.vendedorId));
        }
      }
      const porRuta = Object.values(porRutaAcc)
        .map((x: any) => ({
          rutaId: x.rutaId, ruta: x.ruta,
          cartones: x.cartones, impacto: x.impacto, registros: x.registros,
          motivoTop: Object.entries(x.motivos).sort((a, b) => (b[1] as number) - (a[1] as number))[0]?.[0] || null,
          vendedores: [...x.vendedores].sort(),
          camiones: [...x.camiones].sort()
        }))
        .filter(x => x.cartones > 0)
        .sort((a, b) => b.cartones - a.cartones);

      // Ranking por vendedor
      const porVendedorAcc: Record<string, any> = {};
      for (const d of withRuta) {
        const key = d.vendedorId || 'SIN_VENDEDOR';
        if (!porVendedorAcc[key]) porVendedorAcc[key] = { vendedorId: d.vendedorId || null, vendedor: userName(d.vendedorId), cartones: 0, impacto: 0, registros: 0, rutas: new Set<string>() };
        const item = porVendedorAcc[key];
        item.cartones += Number(d.cantidad);
        item.impacto += Number(d.impactoFinanciero);
        item.registros += 1;
        item.rutas.add(rutaNombre(d.rutaId));
      }
      const porVendedor = Object.values(porVendedorAcc)
        .map((x: any) => ({ vendedorId: x.vendedorId, vendedor: x.vendedor, cartones: x.cartones, impacto: x.impacto, registros: x.registros, rutas: [...x.rutas].sort() }))
        .filter(x => x.cartones > 0)
        .sort((a, b) => b.cartones - a.cartones);

      // Por producto
      const porProductoAcc: Record<string, any> = {};
      for (const d of filtrados) {
        if (!porProductoAcc[d.producto]) porProductoAcc[d.producto] = { producto: d.producto, cartones: 0, impacto: 0, registros: 0 };
        porProductoAcc[d.producto].cartones += Number(d.cantidad);
        porProductoAcc[d.producto].impacto += Number(d.impactoFinanciero);
        porProductoAcc[d.producto].registros += 1;
      }
      const porProducto = Object.values(porProductoAcc).sort((a, b) => b.cartones - a.cartones);

      // Por motivo
      const porMotivoAcc: Record<string, any> = {};
      for (const d of filtrados) {
        if (!porMotivoAcc[d.motivo]) porMotivoAcc[d.motivo] = { motivo: d.motivo, cartones: 0, impacto: 0, registros: 0 };
        porMotivoAcc[d.motivo].cartones += Number(d.cantidad);
        porMotivoAcc[d.motivo].impacto += Number(d.impactoFinanciero);
        porMotivoAcc[d.motivo].registros += 1;
      }
      const porMotivo = Object.values(porMotivoAcc).sort((a, b) => b.cartones - a.cartones);

      // Tendencia diaria
      const tendenciaAcc: Record<string, any> = {};
      for (const d of filtrados) {
        const dia = String(d.fecha).slice(0, 10);
        if (!tendenciaAcc[dia]) tendenciaAcc[dia] = { fecha: dia, cartones: 0, impacto: 0, registros: 0 };
        tendenciaAcc[dia].cartones += Number(d.cantidad);
        tendenciaAcc[dia].impacto += Number(d.impactoFinanciero);
        tendenciaAcc[dia].registros += 1;
      }
      const tendencia = Object.values(tendenciaAcc).sort((a: any, b: any) => (a.fecha < b.fecha ? -1 : 1));

      res.json({
        rango: { fechaInicio: fechaInicio || null, fechaFin: fechaFin || null },
        totales: {
          cartones: filtrados.reduce((a, d) => a + Number(d.cantidad), 0),
          impacto: filtrados.reduce((a, d) => a + Number(d.impactoFinanciero), 0),
          registros: filtrados.length
        },
        porRuta, porVendedor, porProducto, porMotivo, tendencia
      });
    } catch (error: any) { res.status(500).json({ error: error.message }); }
  });

}
