import { and, eq, inArray, ne } from 'drizzle-orm';
import * as schema from '../../../db/schema';
import { calcularOrdenRuta } from '../../services/logistica/orden-ruta';

export type CreacionGuiaDependencies = {
  app: any;
  db: any;
  nextGuiaDespachoConsecutivo: () => string;
  registrarPesoPunto: (opts: any) => Promise<void>;
  recordEvent: (...args: any[]) => Promise<void>;
  httpError: (res: any, error: any) => any;
  ApiError: new (status: number, message: string) => Error;
  requirePermission: (...args: any[]) => any;
};

/** Registra la creación transaccional de guías y recibe sus efectos laterales por inyección. */
export function registrarCreacionGuia({ app, db, nextGuiaDespachoConsecutivo, recordEvent, httpError, ApiError, requirePermission }: CreacionGuiaDependencies) {
  app.post("/api/logistica/guias", requirePermission(['carga_camion', 'rutas'], 'create'), async (req, res) => {
    try {
      const { camionId, rutaId, etiquetasIds, responsableTransporte, vendedorId, clienteIds, colchonEtiquetaIds } = req.body;
      if (!camionId || !Array.isArray(etiquetasIds) || etiquetasIds.length === 0) {
        return res.status(400).json({ error: "Se requiere camionId y al menos una etiqueta para la guía" });
      }
      const camion = await db.query.camiones.findFirst({ where: eq(schema.camiones.id, camionId) });
      if (!camion) return res.status(400).json({ error: "Camión no encontrado" });
      if (vendedorId) {
        const vendedor = await db.query.users.findFirst({ where: eq(schema.users.id, vendedorId) });
        if (!vendedor || !['Vendedor', 'Comercial'].includes(vendedor.role)) {
          return res.status(400).json({ error: `Vendedor de ruta inválido: ${vendedor?.name || vendedorId} no es un vendedor` });
        }
      }

      let totalCartonesResumen = 0;
      let etiquetasParaTraza: any[] = [];
      let guiaIdRef: string | null = null;
      await db.transaction(async (tx) => {
        // 1. Un camión no puede tener 2 guías abiertas a la vez
        const guiaAbierta = await tx.query.guias_despacho.findFirst({
          where: and(
            eq(schema.guias_despacho.camionId, camionId),
            ne(schema.guias_despacho.estado, 'Cerrada'),
            ne(schema.guias_despacho.estado, 'Anulada')
          )
        });
        if (guiaAbierta) throw new ApiError(409, `El camión "${camion.nombre}" ya tiene una guía activa: ${guiaAbierta.consecutivo}`);

        // 2. Cargar etiquetas candidatas (solo estado EnBodega)
        const etiquetasCargar = await tx.query.etiquetas.findMany({
          where: and(
            inArray(schema.etiquetas.id, etiquetasIds),
            eq(schema.etiquetas.estado, 'EnBodega')
          )
        });
        const etiquetasSolicitadas = await tx.query.etiquetas.findMany({ where: inArray(schema.etiquetas.id, etiquetasIds) });
        if (etiquetasCargar.length !== etiquetasIds.length) {
          const noCargables = etiquetasSolicitadas.filter(e => e.estado !== 'EnBodega').map(e => `${e.codigoUnico} (${e.estado})`);
          throw new ApiError(400, `Etiquetas no cargables (deben estar EnBodega): ${noCargables.join(', ')}`);
        }
        const extraIds = Array.isArray(colchonEtiquetaIds) ? [...new Set(colchonEtiquetaIds.map(String))] : [];
        if (extraIds.some((id: string) => !etiquetasIds.includes(id))) {
          throw new ApiError(400, 'El colchón extra debe estar dentro de las etiquetas seleccionadas para esta guía');
        }
        const colchón = etiquetasCargar
          .filter((e: any) => extraIds.includes(e.id))
          .map((e: any) => ({ etiquetaId: e.id, producto: e.producto, unidad: 'kg', cantidad: Number(e.pesoNeto) || 0 }));

        // 3. La carga solo admite etiquetas pesadas en kg. No se convierten
        // conteos históricos de cartones ni se infiere un peso por empaque.
        const sinPesaje = etiquetasCargar.filter((e: any) => !(Number(e.pesoNeto ?? e.pesoBodega) > 0) || (e.pesoNeto != null && !e.pesoRegistradoEn) || (e.pesoNeto != null && !['Manual', 'Bascula'].includes(String(e.pesoOrigen))));
        if (sinPesaje.length) throw new ApiError(409, `Registre el peso neto real en kg antes de cargar: ${sinPesaje.map((e: any) => e.codigoUnico).join(', ')}`);
        const totalKg = etiquetasCargar.reduce((a, e: any) => a + Number(e.pesoNeto ?? e.pesoBodega), 0);
        totalCartonesResumen = totalKg;
        const capacidadKg = Number(camion.capacidad_cartones || 0);
        if (capacidadKg > 0 && totalKg > capacidadKg + 0.0001) {
          throw new ApiError(400, `Excede capacidad: la carga es de ${totalKg.toFixed(2)} kg y supera la capacidad del camión (${capacidadKg.toFixed(2)} kg).`);
        }
        // 4. Reservar disponibilidad para órdenes pendientes. Administración
        // envía la orden; el saldo solo se mueve cuando Bodega confirma carga.
        const guiasPendientes = await tx.query.guias_despacho.findMany({ where: eq(schema.guias_despacho.estado, 'PendienteCarga') });
        const guiasPendientesIds = guiasPendientes.map((g: any) => g.id);
        const detallesPendientes = guiasPendientesIds.length
          ? await tx.query.guias_despacho_detalle.findMany({ where: inArray(schema.guias_despacho_detalle.guiaId, guiasPendientesIds) })
          : [];
        const etiquetasPendientesIds = detallesPendientes.map((d: any) => d.etiquetaId).filter(Boolean);
        const etiquetasPendientes = etiquetasPendientesIds.length
          ? await tx.query.etiquetas.findMany({ where: inArray(schema.etiquetas.id, etiquetasPendientesIds) })
          : [];
        const etiquetasPendientesPorId = new Map<string, any>(etiquetasPendientes.map((e: any) => [String(e.id), e]));
        const kgReservados = new Map<string, number>();
        for (const detalle of detallesPendientes as any[]) {
          const etiqueta = etiquetasPendientesPorId.get(String(detalle.etiquetaId || ''));
          if (!etiqueta || etiqueta.estado !== 'ReservadaCarga') continue;
          kgReservados.set(etiqueta.producto, (kgReservados.get(etiqueta.producto) || 0) + Number(etiqueta.pesoNeto ?? detalle.cantidadKg ?? detalle.cartones));
        }

        const kgPorProducto = new Map<string, number>();
        for (const etiqueta of etiquetasCargar as any[]) kgPorProducto.set(etiqueta.producto, (kgPorProducto.get(etiqueta.producto) || 0) + Number(etiqueta.pesoNeto ?? etiqueta.pesoBodega));
        for (const [producto, cantidadKg] of kgPorProducto) {
          const saldosBodega = await tx.query.inventario.findMany({
            where: and(
              eq(schema.inventario.producto, producto),
              eq(schema.inventario.ubicacion, 'Bodega Central'),
              eq(schema.inventario.unidad, 'kg')
            )
          });
          const stockDisponible = saldosBodega.reduce((sum: number, saldo: any) => sum + Number(saldo.cantidad || 0), 0);
          const libre = stockDisponible - (kgReservados.get(producto) || 0);
          if (libre + 0.0001 < cantidadKg) {
            throw new ApiError(400, `Stock libre insuficiente en Bodega Central para ${producto}: ${Math.max(0, libre).toFixed(2)} kg disponibles; se requieren ${cantidadKg.toFixed(2)} kg.`);
          }
        }

        // 5. Orden de recorrido sugerido (nearest neighbor desde el centróide de la ruta)
        const ruta = rutaId ? await tx.query.rutas.findFirst({ where: eq(schema.rutas.id, rutaId) }) : undefined;
        let rutaOrdenJson: string | null = null;
        let idsClientesRuta: string[] = [];
        if (ruta?.cliente_ids) {
          try { idsClientesRuta = JSON.parse(ruta.cliente_ids); } catch { /* noop */ }
        }
        const idsSeleccionados = Array.isArray(clienteIds) && clienteIds.length ? clienteIds.map(String) : idsClientesRuta;
        const clientesSolicitados = idsSeleccionados.length
          ? await tx.query.clientes.findMany({ where: inArray(schema.clientes.id, idsSeleccionados) })
          : [];
        if (clientesSolicitados.length !== idsSeleccionados.length) throw new ApiError(400, 'Uno o más clientes seleccionados no existen');
        const clientesRuta = idsSeleccionados.length ? clientesSolicitados : [];
        rutaOrdenJson = calcularOrdenRuta(clientesRuta as any[], ruta);

        // 6. Crear guía + detalle
        const guiaId = crypto.randomUUID();
        guiaIdRef = guiaId;
        await tx.insert(schema.guias_despacho).values({
          id: guiaId,
          consecutivo: nextGuiaDespachoConsecutivo(),
          camionId,
          rutaId: rutaId || null,
          vendedorId: vendedorId || camion.vendedor_id || null,
          clientesIds: idsSeleccionados.length ? JSON.stringify(idsSeleccionados) : null,
          colchonExtraJson: colchón.length ? JSON.stringify(colchón) : null,
          fecha: new Date().toISOString(),
          horaCarga: null,
          responsableCarga: null,
          responsableTransporte: responsableTransporte || null,
          totalCartones: totalKg,
          totalKg,
          pesoSalida: null,
          estado: 'PendienteCarga',
          rutaOrdenJson
        });

        for (const etiqueta of etiquetasCargar as any[]) {
          await tx.insert(schema.guias_despacho_detalle).values({
            id: crypto.randomUUID(),
            guiaId,
            etiquetaId: etiqueta.id,
            producto: etiqueta.producto,
            cartones: Number(etiqueta.pesoNeto),
            cantidadKg: Number(etiqueta.pesoNeto),
            pesoAnden: etiqueta.pesoBruto || null,
            estadoSalida: 'pendiente'
          });

          // Administración reserva las etiquetas indicadas en la orden. La
          // custodia y el movimiento de inventario cambian cuando Bodega
          // confirma que cargó físicamente el camión.
          await tx.update(schema.etiquetas)
            .set({ estado: 'ReservadaCarga', ubicacionActual: 'Bodega Central', guiaDespachoId: guiaId })
            .where(eq(schema.etiquetas.id, etiqueta.id));

          etiquetasParaTraza.push({ etiquetaId: etiqueta.id, codigo: etiqueta.codigoUnico });
        }
      });

      // Registrar la reserva; la traza de carga real la escribe Bodega al confirmar.
      for (const e of etiquetasParaTraza) {
        await recordEvent(e.etiquetaId, 'Reservada para carga', 'Bodega Central', guiaIdRef, req.headers['x-user-id'] as string || 'system');
      }

      const colchonResumen = await db.query.guias_despacho.findFirst({ where: eq(schema.guias_despacho.id, guiaIdRef!) });
      const colchonExtra = colchonResumen?.colchonExtraJson ? JSON.parse(colchonResumen.colchonExtraJson) : [];
      res.status(201).json({ success: true, message: `Orden de carga enviada a Bodega: ${totalCartonesResumen.toFixed(2)} kg`, totalKg: totalCartonesResumen, colchonKg: colchonExtra.reduce((s: number, x: any) => s + Number(x.cantidad || 0), 0), colchonPorProducto: colchonExtra, estado: 'PendienteCarga' });
    } catch (error: any) {
      httpError(res, error);
    }
  });
}
