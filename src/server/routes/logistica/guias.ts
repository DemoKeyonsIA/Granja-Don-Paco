import { and, eq, inArray, notInArray } from 'drizzle-orm';
import * as schema from '../../../db/schema';
import { resumenDineroVentasRuta } from '../../../lib/finanzasRuta';
import { rolesParaUsuario } from '../../../lib/role-permissions';
import { clientesVisiblesDelVendedor } from '../../clientes-scope';

type GuiaDetalleHelpers = {
  estadoLogicoGuia: (guia: any) => string;
  leerColchonExtra: (raw: any) => any[];
  round2: (value: number) => number;
  requirePermission: (...args: any[]) => any;
};

function agruparPor<T>(filas: T[], obtenerClave: (fila: T) => string | null | undefined): Map<string, T[]> {
  const grupos = new Map<string, T[]>();
  for (const fila of filas) {
    const clave = obtenerClave(fila);
    if (!clave) continue;
    const grupo = grupos.get(clave);
    if (grupo) grupo.push(fila);
    else grupos.set(clave, [fila]);
  }
  return grupos;
}

/** Registra la lectura de detalle de una guía de despacho y su contexto de ruta. */
export function registrarRutaDetalleGuia(app: any, db: any, helpers: GuiaDetalleHelpers) {
  const {
    estadoLogicoGuia,
    leerColchonExtra,
    round2,
    requirePermission,
  } = helpers;

  app.get('/api/logistica/guias/:id', requirePermission(['ventas', 'inventario_bodega'], 'view'), async (req: any, res: any) => {
    try {
      const guia = await db.query.guias_despacho.findFirst({ where: eq(schema.guias_despacho.id, req.params.id) });
      if (!guia) return res.status(404).json({ error: 'Guía no encontrada' });
      const roles = rolesParaUsuario(req.usuario?.role, req.usuario?.roles);
      const esComercial = roles.includes('Comercial');
      const esBodeguero = roles.includes('Bodeguero');
      if (esBodeguero) {
        if (guia.estado !== 'PendienteCarga') return res.status(403).json({ error: 'Bodega solo puede revisar órdenes pendientes de carga.' });
      } else if (esComercial || !roles.includes('Admin')) {
        const camion = guia.camionId ? await db.query.camiones.findFirst({ where: eq(schema.camiones.id, guia.camionId) }) : null;
        const asignada = String(guia.vendedorId || '') === String(req.usuario?.id || '')
          || [camion?.camioneroId, camion?.vendedor_id].some(id => String(id || '') === String(req.usuario?.id || ''));
        if (!asignada) return res.status(403).json({ error: 'Solo puede consultar las guías asignadas a su usuario.' });
      }
      const [detalles, etiquetasData, camionesData, facturasData, rutasData, clientesData, cierreCaja] = await Promise.all([
        db.query.guias_despacho_detalle.findMany({ where: eq(schema.guias_despacho_detalle.guiaId, guia.id) }),
        db.query.etiquetas.findMany(),
        db.query.camiones.findMany(),
        db.query.facturas.findMany({ where: eq(schema.facturas.guiaId, guia.id) }),
        db.query.rutas.findMany(),
        db.query.clientes.findMany(),
        db.query.cierres_caja_ruta.findFirst({ where: eq(schema.cierres_caja_ruta.guiaId, guia.id) }).catch(() => null),
      ]);
      const desperdiciosRuta = await db.query.desperdicios.findMany({ where: eq(schema.desperdicios.guiaId, guia.id) }).catch(() => [] as any[]);
      const documentosElectronicosData = facturasData.length
        ? await db.query.facturas_electronicas.findMany({ where: inArray(schema.facturas_electronicas.facturaId, facturasData.map((factura: any) => factura.id)) }).catch(() => [] as any[])
        : [];

      // Las tablas de ventas y retornos pueden faltar en bases demo/legacy.
      let ventasRutaData: any[] = [];
      let retornosRutaData: any[] = [];
      try { ventasRutaData = await db.query.ventas_ruta.findMany({ where: eq(schema.ventas_ruta.guiaId, guia.id) }); } catch { ventasRutaData = []; }
      try { ventasRutaData = [...ventasRutaData, ...(await db.query.ventas_ruta_kg.findMany({ where: eq(schema.ventas_ruta_kg.guiaId, guia.id) })).map((v: any) => { let asignacionesEtiquetas: any[] = []; try { asignacionesEtiquetas = JSON.parse(v.etiquetasAsignadasJson || '[]'); } catch { /* ventas previas sin asignación FEFO */ } return { ...v, cantidadKg: Number(v.cantidadKg), cartones: Number(v.cantidadKg), precioUnitario: Number(v.precioKg), unidad: 'kg', asignacionesEtiquetas }; })]; } catch { /* tablas demo antiguas */ }
      try { retornosRutaData = await db.query.retornos_camion.findMany({ where: eq(schema.retornos_camion.guiaId, guia.id) }); } catch { retornosRutaData = []; }
      const gastosRuta = await db.query.gastos.findMany().catch(() => [] as any[]);
      const gastosEfectivoGuia = round2(gastosRuta
        .filter((g: any) => g.guiaId === guia.id && (g.medioPago || 'Efectivo') === 'Efectivo')
        .reduce((s: number, g: any) => s + Number(g.monto || 0), 0));
      const pagosPorFactura = new Map<string, any[]>();
      if (facturasData.length) {
        const pagosData = await db.query.pagos.findMany({ where: inArray(schema.pagos.facturaId, facturasData.map((factura: any) => factura.id)) }).catch(() => [] as any[]);
        for (const pago of pagosData) pagosPorFactura.set(pago.facturaId, [...(pagosPorFactura.get(pago.facturaId) || []), { metodo: pago.metodo, monto: Number(pago.monto) }]);
      }
      ventasRutaData = ventasRutaData.map((venta: any) => ({ ...venta, pagos: pagosPorFactura.get(venta.facturaId) || [] }));
      const dineroRuta = resumenDineroVentasRuta(ventasRutaData, retornosRutaData);
      const camion = camionesData.find((c: any) => c.id === guia.camionId) || null;
      const detalleConEtiquetas = detalles.map((d: any) => {
        const etiqueta = etiquetasData.find((e: any) => e.id === d.etiquetaId);
        return {
          ...d,
          codigoUnico: etiqueta?.codigoUnico || null,
          estadoEtiqueta: etiqueta?.estado || null,
          lote: etiqueta?.lote || null,
          pesoBodega: etiqueta?.pesoBodega || null,
          pesoNeto: etiqueta?.pesoNeto || null,
          saldoKg: etiqueta?.saldoKg ?? etiqueta?.pesoNeto ?? null,
        };
      });

      // Si la guía no define paradas, se usa la ruta del camión y luego clientes activos.
      const rutaRec = guia.rutaId ? rutasData.find((r: any) => r.id === guia.rutaId) : null;
      let clienteIdsRuta: string[] = [];
      try {
        if (guia.clientesIds) clienteIdsRuta = JSON.parse(guia.clientesIds);
        else if (rutaRec?.cliente_ids) clienteIdsRuta = JSON.parse(rutaRec.cliente_ids);
      } catch { clienteIdsRuta = []; }
      let clientesRuta = clienteIdsRuta.length > 0
        ? clientesData.filter((c: any) => clienteIdsRuta.includes(c.id))
        : (camion?.ruta_defecto
          ? clientesData.filter((c: any) => c.ruta === camion.ruta_defecto)
          : clientesData);
      clientesRuta = clientesRuta.filter((c: any) => c.estado !== 'Inactivo');
      let idsVisiblesVendedor: Set<string> | null = null;
      if (esComercial) {
        const visibles = await clientesVisiblesDelVendedor(db, String(req.usuario?.id || ''));
        idsVisiblesVendedor = new Set(visibles.map((cliente: any) => String(cliente.id)));
        clientesRuta = clientesRuta.filter((cliente: any) => idsVisiblesVendedor?.has(String(cliente.id)) ?? false);
      }
      if (clientesRuta.length === 0 && !esComercial) clientesRuta = clientesData.filter((c: any) => c.estado !== 'Inactivo');
      const ordenCrudo = guia.rutaOrdenJson ? JSON.parse(guia.rutaOrdenJson) : [];
      const ordenVisita = esComercial
        ? ordenCrudo.filter((item: any) => idsVisiblesVendedor?.has(String(item.clienteId || '')))
        : ordenCrudo;
      const ordenVisitaCompleta = (ordenVisita || []).map((o: any) => {
        const cliente = clientesRuta.find((c: any) => c.id === o.clienteId);
        return cliente ? {
          ...o,
          nombre: o.nombre || cliente.nombre,
          email: cliente.email || null,
          condicionPago: cliente.condicion_pago || 'Contado',
          limiteCredito: Number(cliente.limite_credito || 0),
          saldoPendiente: Number(cliente.saldo_pendiente || 0),
        } : o;
      });
      const clientesRutaMap = clientesRuta
        .filter((c: any) => !(ordenVisita || []).some((o: any) => o.clienteId === c.id))
        .map((c: any) => ({
          clienteId: c.id,
          nombre: c.nombre,
          email: c.email || null,
          prioridad: c.prioridad || 'Normal',
          condicionPago: c.condicion_pago || 'Contado',
          limiteCredito: Number(c.limite_credito || 0),
          saldoPendiente: Number(c.saldo_pendiente || 0),
          ventanaIni: c.ventana_entrega_ini,
          ventanaFin: c.ventana_entrega_fin,
        }));
      const ventas = ventasRutaData.map((v: any) => {
        const factura = facturasData.find((f: any) => f.id === v.facturaId);
        const documentoFiscal = documentosElectronicosData.find((documento: any) => documento.facturaId === v.facturaId);
        return ({
        ventaId: v.id,
        tiqueteConsecutivo: v.tiqueteConsecutivo,
        clienteId: v.clienteId || null,
        facturaConsecutivo: factura?.consecutivo || null,
        tipoDocumento: documentoFiscal?.tipoDocumento || (v.facturaId ? 'Factura' : 'Tiquete'),
        documentoFiscalConsecutivo: documentoFiscal?.consecutivo || null,
        estadoFiscal: documentoFiscal?.estado || null,
        producto: v.producto,
        cartones: Number(v.cartones),
        cantidadKg: Number(v.cantidadKg ?? v.cartones),
        unidad: v.unidad || 'cartones',
        total: Number(v.total),
        cobro: v.cobro,
        pagos: v.pagos || [],
        facturaId: v.facturaId || null,
        fechaHora: v.fechaHora,
        etiquetaId: v.etiquetaId || null,
        lotesAsignados: v.asignacionesEtiquetas || [],
        estado: v.estado,
      });
      });

      return res.json({
        ...guia,
        colchonExtra: leerColchonExtra(guia.colchonExtraJson),
        colchonCartones: leerColchonExtra(guia.colchonExtraJson).reduce((s: number, x: any) => s + Number(x.cantidad || 0), 0),
        estadoLogico: estadoLogicoGuia(guia),
        cierreCaja: cierreCaja || null,
        desperdiciosRuta,
        cajaResumen: { ...dineroRuta, gastosEfectivo: gastosEfectivoGuia, efectivoEsperado: round2(dineroRuta.efectivo - gastosEfectivoGuia) },
        camionNombre: camion?.nombre || guia.camionId || null,
        placa: camion?.placa || null,
        detalle: detalleConEtiquetas,
        facturas: facturasData,
        ventas,
        rutaOrden: ordenVisitaCompleta,
        clientesRuta: [...ordenVisitaCompleta, ...clientesRutaMap],
      });
    } catch (error: any) {
      return res.status(500).json({ error: error.message });
    }
  });
}

/** Registra las rutas de consulta y transición operativa de guías. */
export function registrarRutasGuias(app: any, db: any, helpers: GuiaDetalleHelpers) {
  const { estadoLogicoGuia, leerColchonExtra, round2, requirePermission } = helpers;

  app.get('/api/logistica/guias', requirePermission(['ventas', 'inventario_bodega'], 'view'), async (_req: any, res: any) => {
    try {
      const roles = rolesParaUsuario(_req.usuario?.role, _req.usuario?.roles);
      let guiasVisibles: any[];
      let camionesData: any[];
      if (roles.includes('Admin')) {
        [guiasVisibles, camionesData] = await Promise.all([
          db.query.guias_despacho.findMany({ orderBy: schema.guias_despacho.fecha }),
          db.query.camiones.findMany(),
        ]);
      } else if (roles.includes('Bodeguero')) {
        [guiasVisibles, camionesData] = await Promise.all([
          db.query.guias_despacho.findMany({ where: eq(schema.guias_despacho.estado, 'PendienteCarga'), orderBy: schema.guias_despacho.fecha }),
          db.query.camiones.findMany(),
        ]);
      } else {
        camionesData = await db.query.camiones.findMany();
        const asignados = camionesData.filter((c: any) => (c.camioneroId || c.vendedor_id) === _req.usuario?.id).map((c: any) => String(c.id));
        if (asignados.length === 0) return res.json([]);
        guiasVisibles = await db.query.guias_despacho.findMany({
          where: inArray(schema.guias_despacho.camionId, asignados),
          orderBy: schema.guias_despacho.fecha,
        });
      }
      if (guiasVisibles.length === 0) return res.json([]);
      const rutasData = await db.query.rutas.findMany();
      const guiaIds = guiasVisibles.map((g: any) => g.id);
      const [detalles, etiquetasData, facturasData, ventasLegacy, ventasKg] = await Promise.all([
        db.query.guias_despacho_detalle.findMany({ where: inArray(schema.guias_despacho_detalle.guiaId, guiaIds) }),
        db.query.etiquetas.findMany({ where: inArray(schema.etiquetas.guiaDespachoId, guiaIds) }),
        db.query.facturas.findMany({ where: inArray(schema.facturas.guiaId, guiaIds) }),
        db.query.ventas_ruta.findMany({ where: inArray(schema.ventas_ruta.guiaId, guiaIds) }).catch(() => [] as any[]),
        db.query.ventas_ruta_kg.findMany({ where: inArray(schema.ventas_ruta_kg.guiaId, guiaIds) }).catch(() => [] as any[]),
      ]);
      const facturaIds = facturasData.map((f: any) => f.id);
      const detallesFacturaData = facturaIds.length > 0
        ? await db.query.detallesFactura.findMany({ where: inArray(schema.detallesFactura.facturaId, facturaIds) })
        : [];
      const ventasRutaData = [
        ...ventasLegacy,
        ...ventasKg.map((v: any) => ({ ...v, cartones: Number(v.cantidadKg), unidad: 'kg' })),
      ];
      const detallesPorGuia = agruparPor(detalles as any[], (d: any) => d.guiaId);
      const etiquetasPorId = new Map<string, any>((etiquetasData as any[]).map((e: any) => [String(e.id), e]));
      const etiquetasPorGuia = agruparPor((etiquetasData as any[]).filter((e: any) => e.estado === 'Entregada'), (e: any) => e.guiaDespachoId);
      const facturasPorGuia = agruparPor(facturasData as any[], (f: any) => f.guiaId);
      const ventasPorGuia = agruparPor(ventasRutaData as any[], (v: any) => v.guiaId);
      const detallesPorFactura = agruparPor(detallesFacturaData as any[], (d: any) => d.facturaId);
      const vendedoresIds = [...new Set(guiasVisibles.map((g: any) => String(g.vendedorId || '')).filter(Boolean))];
      const vendedoresData = vendedoresIds.length
        ? await db.query.users.findMany({ where: inArray(schema.users.id, vendedoresIds) })
        : [];
      const vendedoresPorId = new Map<string, any>(vendedoresData.map((v: any) => [String(v.id), v]));
      const resumen = guiasVisibles.map((g: any) => {
        const camion = camionesData.find((c: any) => c.id === g.camionId) || null;
        const detallesGuia = detallesPorGuia.get(g.id) || [];
        const tiquetesGuia = (ventasPorGuia.get(g.id) || []).filter((v: any) => v.estado === 'Emitida');
        const vendido = tiquetesGuia.length > 0
          ? tiquetesGuia.reduce((acc: number, v: any) => acc + Number(v.cartones), 0)
          : (facturasPorGuia.get(g.id) || [])
            .reduce((acc: number, f: any) => acc + (detallesPorFactura.get(f.id) || []).reduce((a: number, d: any) => a + Number(d.cantidad), 0), 0);
        const entregadas = (etiquetasPorGuia.get(g.id) || []).length;
        const colchonExtra = leerColchonExtra(g.colchonExtraJson);
        return {
          ...g,
          colchonExtra,
          colchonCartones: colchonExtra.reduce((s: number, x: any) => s + Number(x.cantidad || 0), 0),
          estadoLogico: estadoLogicoGuia(g),
          camionNombre: camion?.nombre || g.camionId || null,
          rutaNombre: rutasData.find((r: any) => r.id === g.rutaId)?.nombre || g.rutaNombre || camion?.ruta_defecto || (camion?.nombre ? `Ruta de ${camion.nombre}` : 'Ruta sin asignar'),
          vendedorNombre: vendedoresPorId.get(String(g.vendedorId || ''))?.name || null,
          placa: camion?.placa || null,
          totalEtiquetas: detallesGuia.length,
          detalle: detallesGuia.map((detalle: any) => {
            const etiqueta = detalle.etiquetaId ? etiquetasPorId.get(String(detalle.etiquetaId)) : null;
            return {
              ...detalle,
              codigoUnico: etiqueta?.codigoUnico || null,
              producto: detalle.producto || etiqueta?.producto || 'Producto',
              pesoNeto: etiqueta?.pesoNeto ?? detalle.cantidadKg ?? detalle.cartones,
              lote: etiqueta?.lote || null,
              estadoEtiqueta: etiqueta?.estado || null,
            };
          }),
          totalVendido: vendido,
          totalVendidoKg: vendido,
          avance: g.totalCartones > 0 ? Math.round((vendido / g.totalCartones) * 100) : 0,
          entregadas,
        };
      });
      return res.json(resumen);
    } catch (error: any) {
      return res.status(500).json({ error: error.message });
    }
  });

  app.get('/api/logistica/guias-activas', requirePermission(['ventas', 'inventario_bodega'], 'view'), async (req: any, res: any) => {
    try {
      const roles = rolesParaUsuario(req.usuario?.role, req.usuario?.roles);
      const camionesData = await db.query.camiones.findMany();
      const administrador = roles.includes('Admin');
      const esComercial = roles.includes('Comercial');
      const camionesAsignados: string[] | null = administrador ? null : camionesData.filter((c: any) =>
        [c.camioneroId, c.camionero_id, c.vendedor_id].some(id => String(id || '') === String(req.usuario?.id || ''))
      ).map((c: any) => String(c.id));
      const abiertas = await db.query.guias_despacho.findMany({ where: notInArray(schema.guias_despacho.estado, ['Cerrada', 'Anulada']) });
      const activas = administrador ? abiertas : abiertas.filter((guia: any) =>
        (['Cargada', 'EnRuta'].includes(String(guia.estado || '')) && (camionesAsignados || []).includes(String(guia.camionId || '')))
        || (esComercial && String(guia.vendedorId || '') === String(req.usuario?.id || ''))
      );
      if (activas.length === 0) return res.json([]);
      const guiaIds = activas.map((g: any) => g.id);
      const detallesData = await db.query.guias_despacho_detalle.findMany({ where: inArray(schema.guias_despacho_detalle.guiaId, guiaIds) });
      const detallesPorGuia = agruparPor(detallesData as any[], (d: any) => d.guiaId);
      return res.json(activas.map((g: any) => {
        const camion = camionesData.find((c: any) => c.id === g.camionId) || null;
        const colchonExtra = leerColchonExtra(g.colchonExtraJson);
        return {
          ...g,
          colchonExtra,
          colchonCartones: colchonExtra.reduce((s: number, x: any) => s + Number(x.cantidad || 0), 0),
          estadoLogico: estadoLogicoGuia(g),
          camionNombre: camion?.nombre || g.camionId || null,
          totalEtiquetas: (detallesPorGuia.get(g.id) || []).length,
        };
      }));
    } catch (error: any) {
      return res.status(500).json({ error: error.message });
    }
  });

  registrarRutaDetalleGuia(app, db, { estadoLogicoGuia, leerColchonExtra, round2, requirePermission });

  // Bodega confirma la carga física preparada por Administración. La guía y
  // el inventario del camión solo pasan a custodia después de este paso.
  app.post('/api/logistica/guias/:id/confirmar-carga', requirePermission('inventario_bodega', 'create'), async (req: any, res: any) => {
    try {
      if (req.body?.confirmacionFisica !== true) return res.status(400).json({ error: 'Confirme que los productos y cantidades fueron cargados físicamente.' });
      const usuarioId = String(req.usuario?.id || '');
      const responsable = String(req.usuario?.name || 'Bodeguero');
      const ahora = new Date().toISOString();
      const resultado = await db.transaction(async (tx: any) => {
        const guia = await tx.query.guias_despacho.findFirst({ where: eq(schema.guias_despacho.id, String(req.params.id)) });
        if (!guia) throw Object.assign(new Error('No se encontró la orden de carga.'), { statusCode: 404 });
        if (guia.estado !== 'PendienteCarga') throw Object.assign(new Error(`La orden ya no está pendiente (estado: ${guia.estado}). Actualice la pantalla.`), { statusCode: 409 });
        const tomada = await tx.update(schema.guias_despacho).set({ estado: 'Cargando' })
          .where(and(eq(schema.guias_despacho.id, guia.id), eq(schema.guias_despacho.estado, 'PendienteCarga')))
          .returning({ id: schema.guias_despacho.id });
        if (!tomada.length) throw Object.assign(new Error('Otro usuario ya está procesando esta carga. Actualice la pantalla.'), { statusCode: 409 });
        const camion = guia.camionId ? await tx.query.camiones.findFirst({ where: eq(schema.camiones.id, guia.camionId) }) : null;
        if (!camion) throw Object.assign(new Error('La orden no tiene un camión válido.'), { statusCode: 409 });
        const detalles = await tx.query.guias_despacho_detalle.findMany({ where: eq(schema.guias_despacho_detalle.guiaId, guia.id) });
        if (!detalles.length) throw Object.assign(new Error('La orden no tiene productos por cargar.'), { statusCode: 409 });
        const etiquetas = await tx.query.etiquetas.findMany({ where: inArray(schema.etiquetas.id, detalles.map((d: any) => String(d.etiquetaId || '')).filter(Boolean)) });
        const etiquetasPorId = new Map<string, any>(etiquetas.map((e: any) => [String(e.id), e]));
        const cargas = detalles.map((detalle: any) => {
          const etiqueta = etiquetasPorId.get(String(detalle.etiquetaId || ''));
          const kg = Number(etiqueta?.pesoNeto ?? detalle.cantidadKg ?? detalle.cartones);
          if (!etiqueta || etiqueta.guiaDespachoId !== guia.id || etiqueta.estado !== 'ReservadaCarga' || !Number.isFinite(kg) || kg <= 0) {
            throw Object.assign(new Error('Una etiqueta cambió o ya no está reservada para esta orden. Solicite revisión de Administración.'), { statusCode: 409 });
          }
          return { detalle, etiqueta, kg };
        });
        const totalKg = cargas.reduce((sum: number, item: any) => sum + item.kg, 0);
        if (Number(camion.capacidad_cartones || 0) > 0 && totalKg > Number(camion.capacidad_cartones) + 0.0001) {
          throw Object.assign(new Error('La carga supera la capacidad del camión.'), { statusCode: 409 });
        }

        const stockBodega = new Map<string, any[]>();
        for (const item of cargas) {
          if (!stockBodega.has(item.etiqueta.producto)) {
            const filas = await tx.query.inventario.findMany({ where: and(
              eq(schema.inventario.producto, item.etiqueta.producto),
              eq(schema.inventario.ubicacion, 'Bodega Central'),
              eq(schema.inventario.unidad, 'kg'),
            ) });
            stockBodega.set(item.etiqueta.producto, filas.sort((a: any, b: any) =>
              String(a.fecha_caducidad || '9999').localeCompare(String(b.fecha_caducidad || '9999'))));
          }
        }
        const kgPorProducto = new Map<string, number>();
        cargas.forEach((item: any) => kgPorProducto.set(item.etiqueta.producto, (kgPorProducto.get(item.etiqueta.producto) || 0) + item.kg));
        for (const [producto, requerido] of kgPorProducto) {
          const disponible = (stockBodega.get(producto) || []).reduce((sum: number, fila: any) => sum + Number(fila.cantidad || 0), 0);
          if (disponible + 0.0001 < requerido) throw Object.assign(new Error(`Stock insuficiente en Bodega Central para ${producto}. Disponible: ${disponible.toFixed(2)} kg; requerido: ${requerido.toFixed(2)} kg.`), { statusCode: 409 });
        }

        for (const item of cargas) {
          let restante = item.kg;
          const lotes = stockBodega.get(item.etiqueta.producto) || [];
          // Prioriza el lote de la etiqueta; si el inventario agregado no
          // conserva lote, continúa en FEFO entre los saldos disponibles.
          const ordenados = [...lotes].sort((a: any, b: any) =>
            Number(b.lote === item.etiqueta.lote) - Number(a.lote === item.etiqueta.lote)
            || String(a.fecha_caducidad || '9999').localeCompare(String(b.fecha_caducidad || '9999')));
          for (const fila of ordenados) {
            const saldo = Number(fila.cantidad || 0);
            if (saldo <= 0 || restante <= 0.0001) continue;
            const tomar = Math.min(saldo, restante);
            const actualizado = await tx.update(schema.inventario)
              .set({ cantidad: saldo - tomar, ultima_actualizacion: ahora })
              .where(and(eq(schema.inventario.id, fila.id), eq(schema.inventario.cantidad, fila.cantidad)))
              .returning({ id: schema.inventario.id });
            if (!actualizado.length) throw Object.assign(new Error('El stock cambió mientras se cargaba el camión. Actualice la pantalla.'), { statusCode: 409 });
            fila.cantidad = saldo - tomar;
            restante -= tomar;
          }
          if (restante > 0.0001) throw Object.assign(new Error(`No se pudo descontar el saldo completo de ${item.etiqueta.producto}.`), { statusCode: 409 });

          const camionStock = await tx.query.inventario.findFirst({ where: and(
            eq(schema.inventario.producto, item.etiqueta.producto),
            eq(schema.inventario.ubicacion, camion.nombre),
            eq(schema.inventario.unidad, 'kg'),
          ) });
          if (camionStock) {
            await tx.update(schema.inventario).set({ cantidad: Number(camionStock.cantidad) + item.kg, ultima_actualizacion: ahora }).where(eq(schema.inventario.id, camionStock.id));
          } else {
            await tx.insert(schema.inventario).values({
              id: crypto.randomUUID(), producto: item.etiqueta.producto, cantidad: item.kg,
              unidad: 'kg', ubicacion: camion.nombre, lote: item.etiqueta.lote || null, ultima_actualizacion: ahora,
            });
          }
          await tx.update(schema.etiquetas).set({
            estado: 'Cargada', ubicacionActual: camion.nombre, guiaDespachoId: guia.id, saldoKg: item.kg,
          }).where(eq(schema.etiquetas.id, item.etiqueta.id));
          await tx.update(schema.guias_despacho_detalle).set({ estadoSalida: 'checked' }).where(eq(schema.guias_despacho_detalle.id, item.detalle.id));
          await tx.insert(schema.movimientosInventario).values({
            id: crypto.randomUUID(), producto: item.etiqueta.producto, cantidad: item.kg, unidad: 'kg',
            tipo: 'Carga Camión', origen: 'Bodega Central', destino: camion.nombre,
            fecha: ahora, referencia_id: guia.id, registradoPor: usuarioId, lote: item.etiqueta.lote || null,
          });
          await tx.insert(schema.traza_etiqueta).values({
            id: crypto.randomUUID(), etiquetaId: item.etiqueta.id, tipoEvento: 'Cargada',
            ubicacion: camion.nombre, documentoRef: guia.id, usuarioId, fecha: ahora,
            observaciones: `Carga física confirmada por ${responsable}.`,
          });
        }

        await tx.update(schema.guias_despacho).set({
          estado: 'Cargada', horaCarga: ahora.slice(11, 19), responsableCarga: responsable,
        }).where(eq(schema.guias_despacho.id, guia.id));
        await tx.insert(schema.auditoria).values({
          id: crypto.randomUUID(), usuarioId, accion: 'ConfirmarCargaCamion', modulo: 'Despacho',
          referenciaId: guia.id, valoresAntes: JSON.stringify({ estado: guia.estado }),
          valoresDespues: JSON.stringify({ estado: 'Cargada', camion: camion.nombre, totalKg, etiquetas: cargas.map((c: any) => c.etiqueta.codigoUnico) }),
          motivo: `Bodega confirmó la carga física de ${totalKg.toFixed(2)} kg para ${guia.consecutivo}.`, fecha: ahora,
        });
        return { guiaId: guia.id, consecutivo: guia.consecutivo, totalKg, camion: camion.nombre };
      });
      return res.json({ success: true, ...resultado, message: 'Carga confirmada. El vendedor ya puede revisar y recibir el camión.' });
    } catch (error: any) {
      return res.status(error?.statusCode || 500).json({ error: error?.message || 'No se pudo confirmar la carga.' });
    }
  });

  app.post('/api/logistica/guias/:id/marcar-en-ruta', requirePermission('carga', 'approve'), async (req: any, res: any) => {
    try {
      const guia = await db.query.guias_despacho.findFirst({ where: eq(schema.guias_despacho.id, req.params.id) });
      if (!guia) return res.status(404).json({ error: 'Guía no encontrada' });
      const roles = [req.usuario?.role, ...(req.usuario?.roles || [])].filter(Boolean);
      if (!roles.includes('Admin')) {
        const camion = guia.camionId ? await db.query.camiones.findFirst({ where: eq(schema.camiones.id, guia.camionId) }) : null;
        if (!camion || (camion.camioneroId || camion.vendedor_id) !== req.usuario?.id) return res.status(403).json({ error: 'Solo puede iniciar la ruta de una guía asignada a su camión.' });
      }
      if (guia.estado !== 'Cargada') return res.status(400).json({ error: `Solo una guía Cargada puede pasar a EnRuta (estado actual: ${guia.estado})` });
      await db.update(schema.guias_despacho).set({ estado: 'EnRuta', recibidoEn: new Date().toISOString() }).where(eq(schema.guias_despacho.id, guia.id));
      return res.json({ success: true, message: 'Guía marcada EnRuta' });
    } catch (error: any) {
      return res.status(500).json({ error: error.message });
    }
  });
}
