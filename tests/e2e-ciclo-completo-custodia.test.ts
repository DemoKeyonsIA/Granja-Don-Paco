import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { requestAs } from './helpers/request-as';
import { drizzle } from 'drizzle-orm/libsql';
import * as schema from '../src/db/schema.sqlite';
import type { Express } from 'express';
import fs from 'fs';
import path from 'path';
import { ejecutarDdl, abrirClienteDePrueba } from './helpers/db';

let app: Express;
const authRequest = () => requestAs(app, 'u-log');
let client: any;
const DB_PATH = path.resolve(process.cwd(), '.test-e2e-ciclo.db');


beforeAll(async () => {
  if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
  client = abrirClienteDePrueba(`file:${DB_PATH}`);
  await ejecutarDdl(client);

  // Actores del proceso
  const actores = [
    ['u-enc', 'Encargado Galerón', 'enc@test.com', 'Encargado'],
    ['u-bod', 'Bodeguero', 'bodeguero@test.com', 'Bodeguero'],
    ['u-log', 'Logística', 'logistica@test.com', 'Admin'],
    ['u-cam', 'Camionero', 'camionero@test.com', 'Camionero'],
    ['u-ven', 'Vendedor', 'vendedor@test.com', 'Vendedor'],
    ['u-jef', 'Jefe Bodega', 'jefebodega@test.com', 'Admin'],
  ];
  for (const [id, name, email, role] of actores) {
    await client.execute({ sql: `INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)`, args: [id, name, email, role] });
  }

  const testDb = drizzle(client, { schema });
  await testDb.insert(schema.productosCatalogo).values({
    id: 'prod-huevo-grande', nombre: 'Huevos - Grande', descripcion: 'Huevo vendido por peso',
    unidad: 'kg', kgPorCarton: 1.9, precioBase: 1000, categoria: 'Huevos', estado: 'Activo',
    fechaCreacion: new Date().toISOString(),
  });
  await testDb.insert(schema.listas_precios).values({ id: 'lista-kg', nombre: 'Precio general por kg', tipo: 'Global', estado: 'Activa', fechaInicio: '2026-01-01' });
  await testDb.insert(schema.precios_detalle).values({ id: 'precio-kg', listaId: 'lista-kg', producto: 'Huevos - Grande', precioUnitario: 1000, precioMinimo: 900, precioMaximo: 1100, descuentoMaximo: 0, unidad: 'kg' });
  const mod = await import('../server');
  app = await mod.createApp(true, testDb);
});

afterAll(() => {
  try { if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH); } catch {}
});

const PRECIO_KG = 1000;

async function getInventario() {
  return (await authRequest().get('/api/inventario')).body;
}

async function getEtiquetas() {
  return (await authRequest().get('/api/etiquetas')).body;
}

describe('E2E — CUSTODIA COMPLETA DEL HUEVO: del cartón en el galerón hasta la confirmación del retorno en bodega', () => {
  let granjaId: string;
  let galeronId: string;
  let rutaId: string;
  let camionId: string;
  let clienteEfvoId: string;
  let clienteCreditoId: string;
  let guiaRemisionId: string;
  let guiaDespachoId: string;
  let eA: any;
  let eB: any;
  let eC: any;
  let venta1: any;
  let venta2: any;

  it('P0 — Prepara el mundo: granja+galerón, lote, rutas, clientes y camión', async () => {
    await authRequest().post('/api/granjas/wizard').send({
      nombre: 'Granja Ciclo E2E',
      ubicacion: 'Heredia, CR',
      tipo_produccion: 'Postura',
      encargadoId: 'u-enc',
      galerones: [{ nombre: 'Galerón Norte', capacidad_maxima: 5000 }]
    }).expect(201);

    const granjas = (await authRequest().get('/api/granjas')).body;
    const g = granjas.find((x: any) => x.nombre === 'Granja Ciclo E2E');
    expect(g).toBeDefined();
    granjaId = g.id;

    const galerones = (await authRequest().get('/api/galerones')).body;
    const gal = galerones.find((x: any) => x.granjaId === granjaId);
    expect(gal).toBeDefined();
    galeronId = gal.id;

    const loteRes = await authRequest().post('/api/lotes').send({
      galeronId, fecha_ingreso: new Date().toISOString(),
      cantidad_inicial: 4500, linea_genetica: 'Hy-Line Brown', estado: 'Activo'
    });
    expect(loteRes.status).toBe(200);

    const rutaRes = await authRequest().post('/api/rutas').send({ nombre: 'Ruta Heredia Norte', vendedor_asignado: 'u-ven' });
    expect(rutaRes.status).toBe(201);
    const rutas = (await authRequest().get('/api/rutas')).body;
    rutaId = rutas.find((r: any) => r.nombre === 'Ruta Heredia Norte').id;

    const c1 = await authRequest().post('/api/clientes').send({ nombre: 'Pulpería El Valle', email: 'valle@test.local', ruta: 'Ruta Heredia Norte', condicion_pago: 'Contado' });
    clienteEfvoId = c1.body.id;
    const c2 = await authRequest().post('/api/clientes').send({ nombre: 'Supermercado La Aurora', email: 'aurora@test.local', ruta: 'Ruta Heredia Norte', condicion_pago: 'Credito', limite_credito: 500000 });
    clienteCreditoId = c2.body.id;

    const cam = await authRequest().post('/api/logistica/camiones').send({
      nombre: 'Camión 23', placa: 'CR-023', ruta_defecto: 'Ruta Heredia Norte',
      vendedor_id: 'u-ven', camionero_id: 'u-cam', capacidad_cartones: 200
    });
    expect(cam.status).toBe(201);
    camionId = cam.body.id;
  });

  it('E1 — El ENCARGADO DE GALERÓN registra los cartones recolectados en el galerón', async () => {
    const res = await authRequest()
      .post('/api/produccion/recoleccion')
      .send({ galeron: 'Galerón Norte', detalles: [{ tamano: 'Grande', cantidadKg: 120 }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.success).toBe(true);

    const inv = await getInventario();
    const granja = inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Granja');
    expect(granja).toBeDefined();
    expect(granja).toMatchObject({ cantidad: 120, unidad: 'kg' });

    const mov = (await authRequest().get('/api/inventario/movimientos')).body;
    expect(mov.some((m: any) => m.tipo === 'Entrada Producción' && m.cantidad === 120 && m.unidad === 'kg')).toBe(true);
  });

  it('E2 — El ENCARGADO DE GALERÓN emite la remisión hacia bodega', async () => {
    const res = await authRequest()
      .post('/api/operaciones/remision')
      .send({ granjaId, producto: 'Huevos - Grande', cantidadKg: 100, lote: 'L-CICLO-01', responsable: 'u-enc', transporte: 'Camión 23' });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);

    const inv = await getInventario();
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Granja')).toMatchObject({ cantidad: 20, unidad: 'kg' });
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'EnTransito')).toMatchObject({ cantidad: 100, unidad: 'kg' });
  });

  it('E3 — El JEFE DE BODEGA recibe la remisión: conteo + báscula, diferencia controlada', async () => {
    const list = (await authRequest().get('/api/operaciones/remisiones')).body;
    const guia = list.find((g: any) => g.cantidadKgEsperada === 100 && g.unidad === 'kg');
    expect(guia).toBeDefined();
    expect(guia.estado).toBe('EnTransito');
    expect(guia.consecutivo).toMatch(/^GR-/);
    guiaRemisionId = guia.id;

    const res = await authRequest()
      .post('/api/operaciones/recepcion-remision')
      .send({
        guiaId: guia.id, cantidadKg: 98, pesoBruto: 98,
        motivoDiferencia: '2 kg de huevo quebrado en traslado', responsable: 'u-jef'
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.success).toBe(true);

    const inv = await getInventario();
    // La diferencia controlada (2) salió del tránsito como pérdida: ya no hay stock fantasma EnTransito
    const transito = inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'EnTransito');
    expect(transito).toBeUndefined();
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Bodega Central')).toMatchObject({ cantidad: 98, unidad: 'kg' });

    // El kárdex registra la pérdida en tránsito (se equilibra con el desperdicio)
    const mov = (await authRequest().get('/api/inventario/movimientos')).body;
    const perdida = mov.find((m: any) => m.tipo === 'Pérdida en Tránsito' && m.cantidad === 2 && m.unidad === 'kg');
    expect(perdida).toBeDefined();

    // La diferencia (2) queda controlada como desperdicio de recepción
    const desp = (await authRequest().get('/api/desperdicios')).body;
    const d = desp.find((x: any) => x.cantidad === 2);
    expect(d).toBeDefined();
    expect(d.origen).toMatch(/^Remisión GR-/);
    expect(d.motivo).toContain('huevo quebrado');
  });

  it('E4 — El BODEGUERO alista galerones: nace la etiqueta QR (identidad del cartón)', async () => {
    const res = await authRequest()
      .post('/api/operaciones/alistamiento')
      .send({
        guiaId: guiaRemisionId, producto: 'Huevos - Grande', cantidadKg: 90, kgPorEtiqueta: 30, unidad: 'kg',
        granjaOrigen: 'Granja Ciclo E2E', lote: 'L-CICLO-01', clasificacion: 'Grado A',
        pesoBruto: 90, responsable: 'u-bod'
      });
    expect(res.status).toBe(201);
    expect(res.body.etiquetas).toHaveLength(3);

    const etiq = await getEtiquetas();
    const nuevas = etiq.filter((e: any) => e.estado === 'EnBodega' && e.lote === 'L-CICLO-01');
    expect(nuevas).toHaveLength(3);
    expect(nuevas.every((e: any) => e.cantidad === 30 && e.unidad === 'kg')).toBe(true);
    expect(nuevas.every((e: any) => e.ubicacionActual === 'Bodega Central')).toBe(true);
    expect(nuevas.every((e: any) => e.guiaRemisionId === guiaRemisionId)).toBe(true);
    [eA, eB, eC] = nuevas;

    const rems = (await authRequest().get('/api/operaciones/remisiones')).body;
    expect(rems.find((g: any) => g.id === guiaRemisionId).estado).toBe('Alistada');
    for (const etiqueta of [eA, eB, eC]) {
      await authRequest().post(`/api/etiquetas/${etiqueta.id}/peso-neto`)
        .set('x-user-id', 'u-bod').send({ pesoKg: 30, origen: 'Manual' }).expect(200);
    }
  });

  it('E5 — Administración asigna la carga y Bodega confirma el camión físicamente', async () => {
    const res = await authRequest()
      .post('/api/logistica/guias')
      .set('x-user-id', 'u-log')
      .send({
        camionId, rutaId, etiquetasIds: [eA.id, eB.id, eC.id],
        responsablesCarga: 'u-bod', responsableTransporte: 'u-cam', pesoSalida: 90
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.success).toBe(true);

    const guias = (await authRequest().get('/api/logistica/guias')).body;
    const guia = guias.find((g: any) => g.camionId === camionId && g.estado === 'PendienteCarga');
    expect(guia).toBeDefined();
    guiaDespachoId = guia.id;
    expect(guia.totalKg).toBe(90);
    expect(guia.camionNombre).toBe('Camión 23');
    expect(guia.totalEtiquetas).toBe(3);

    // La orden no cambia existencias hasta que Bodega confirma lo cargado.
    const confirmacion = await authRequest().post(`/api/logistica/guias/${guiaDespachoId}/confirmar-carga`)
      .set('x-user-id', 'u-bod').send({ confirmacionFisica: true });
    expect(confirmacion.status, JSON.stringify(confirmacion.body)).toBe(200);
    expect(confirmacion.body.success).toBe(true);

    const etiq = await getEtiquetas();
    const ea = etiq.find((e: any) => e.id === eA.id);
    const eb = etiq.find((e: any) => e.id === eB.id);
    const ec = etiq.find((e: any) => e.id === eC.id);
    expect(ea).toMatchObject({ estado: 'Cargada', ubicacionActual: 'Camión 23' });
    expect(eb).toMatchObject({ estado: 'Cargada', ubicacionActual: 'Camión 23' });
    expect(ec).toMatchObject({ estado: 'Cargada', ubicacionActual: 'Camión 23' });

    const inv = await getInventario();
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Bodega Central')).toMatchObject({ cantidad: 8, unidad: 'kg' });
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Camión 23')).toMatchObject({ cantidad: 90, unidad: 'kg' });

    const mov = (await authRequest().get('/api/inventario/movimientos')).body;
    expect(mov.some((m: any) => m.tipo === 'Carga Camión' && m.referencia_id === guiaDespachoId)).toBe(true);
  });

  it('E6 — El CAMIONERO confirma la salida: la guía pasa a EnRuta', async () => {
    const res = await authRequest()
      .post(`/api/logistica/guias/${guiaDespachoId}/marcar-en-ruta`)
      .set('x-user-id', 'u-cam');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.success).toBe(true);

    const guias = (await authRequest().get('/api/logistica/guias')).body;
    expect(guias.find((g: any) => g.id === guiaDespachoId).estado).toBe('EnRuta');
  });

  it('E7 — El VENDEDOR entrega en ruta: TQ-0001 efectivo (etiqueta A) y TQ-0002 crédito (etiqueta B)', async () => {
    const v1 = await authRequest()
      .post('/api/logistica/caja/venta')
      .set('x-user-id', 'u-ven')
      .send({
        guiaId: guiaDespachoId, clienteId: clienteEfvoId, etiquetaId: eA.id,
        producto: 'Huevos - Grande', cantidadKg: 30, precioUnitario: PRECIO_KG, cobro: 'Efectivo', correoReceptorConfirmado: true
      });
    expect(v1.status).toBe(201);
    expect(v1.body.tiqueteConsecutivo).toBe('TQ-0001');
    expect(v1.body.etiquetaId).toBe(eA.id);
    venta1 = v1.body;

    const v2 = await authRequest()
      .post('/api/logistica/caja/venta')
      .set('x-user-id', 'u-ven')
      .send({
        guiaId: guiaDespachoId, clienteId: clienteCreditoId, etiquetaId: eB.id,
        producto: 'Huevos - Grande', cantidadKg: 30, precioUnitario: PRECIO_KG, cobro: 'Credito', correoReceptorConfirmado: true
      });
    expect(v2.status).toBe(201);
    expect(v2.body.tiqueteConsecutivo).toBe('TQ-0002');
    venta2 = v2.body;

    const etiq = await getEtiquetas();
    expect(etiq.find((e: any) => e.id === eA.id).estado).toBe('Entregada');
    expect(etiq.find((e: any) => e.id === eB.id).estado).toBe('Entregada');

    const inv = await getInventario();
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Camión 23').cantidad).toBe(30);

    const clientes = (await authRequest().get('/api/clientes')).body;
    expect(clientes.find((c: any) => c.id === clienteCreditoId).saldo_pendiente).toBe(PRECIO_KG * 30);
  });

  it('E8 — El vendedor declara el sobrante físico al cerrar la ruta', async () => {
    const res = await authRequest()
      .post('/api/logistica/caja/fin-dia')
      .set('x-user-id', 'u-ven')
      .send({ guiaId: guiaDespachoId, responsable: 'u-ven', efectivoContado: 30000,
        declaracionDevolucion: [{ producto: 'Huevos - Grande', unidad: 'kg', cantidad: 30 }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.estado).toBe('CajaCerrada');
    expect(res.body.cuadre.tiquetesEmitidos).toBe(2);
    expect(res.body.cuadre.cartonesVendidos).toBe(60);
    expect(res.body.cuadre.restanteCamion).toBe(30);
    expect(res.body.cuadre.mermaPreliminar).toBe(0);
    expect(res.body.cuadre.totalEfectivo).toBe(PRECIO_KG * 30);
  });

  it('E9 — Bodega recibe un conteo independiente y Administración ve la comparación', async () => {
    const res = await authRequest().get(`/api/logistica/cuadre-central?guiaId=${guiaDespachoId}`).set('x-user-id', 'u-jef');
    expect(res.status).toBe(200);
    expect(res.body.puedeCuadrar).toBe(false);
    expect(res.body.controlCruzado.estado).toBe('Pendiente de conteo de Bodega');
    expect(res.body.controlCruzado.lineas[0]).toMatchObject({ cantidadDeclaradaVendedor: 30, cantidadRecibidaBodega: null });

    const recepciones = await authRequest().get('/api/logistica/bodega/cierres-ruta-pendientes').set('x-user-id', 'u-bod');
    expect(recepciones.status).toBe(200);
    expect(recepciones.body.find((item: any) => item.guiaId === guiaDespachoId)).toMatchObject({
      consecutivo: expect.any(String), camionNombre: 'Camión 23', rutaNombre: 'Ruta Heredia Norte',
      productos: [{ producto: 'Huevos - Grande', unidad: 'kg' }],
    });
    expect(JSON.stringify(recepciones.body)).not.toContain('cantidadDevueltaVendedor');

    const recepcion = await authRequest().post('/api/logistica/bodega/retorno/aceptar-sobrante')
      .set('x-user-id', 'u-bod')
      .send({ guiaId: guiaDespachoId, responsable: 'u-bod', conteoPorProducto: [{ producto: 'Huevos - Grande', cantidad: 30 }] });
    expect(recepcion.status, JSON.stringify(recepcion.body)).toBe(200);
    expect(recepcion.body.controlCruzado.diferencias).toHaveLength(0);

    const despues = await authRequest().get(`/api/logistica/cuadre-central?guiaId=${guiaDespachoId}`).set('x-user-id', 'u-jef');
    expect(despues.body.puedeCuadrar).toBe(true);
    expect(despues.body.controlCruzado.estado).toBe('Coincide');
  });

  it('E10 — Administración cierra la ruta sin volver a mover el inventario recibido', async () => {
    const res = await authRequest()
      .post('/api/logistica/cuadre-central')
      .set('x-user-id', 'u-jef')
      .send({ guiaId: guiaDespachoId, responsable: 'u-jef' });
    expect(res.status).toBe(200);
    expect(res.body.estado).toBe('Cerrada');
    expect(res.body.controlCruzado.estado).toBe('Coincide');
    expect(res.body.etiquetasReingresadas).toBe(0);
    expect(res.body.desperdicios).toHaveLength(0);
    expect(res.body.aprobacion).toBeNull();

    // Solo el sobrante no vendido regresa; las etiquetas entregadas no se revierten.
    const etiq = await getEtiquetas();
    expect(etiq.find((e: any) => e.id === eB.id)).toMatchObject({ estado: 'Entregada', ubicacionActual: 'Camión 23' });

    // El inventario se reconcilia una sola vez al confirmar la recepción física.
    const inv = await getInventario();
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Camión 23').cantidad).toBe(0);
    expect(inv.find((i: any) => i.producto === 'Huevos - Grande' && i.ubicacion === 'Bodega Central')).toMatchObject({ cantidad: 38, unidad: 'kg' });

    // Guía cerrada y reconciliada
    const guias = (await authRequest().get('/api/logistica/guias')).body;
    expect(guias.find((g: any) => g.id === guiaDespachoId).estado).toBe('Cerrada');

    // Solo queda el desperdicio controlado de la recepción (2 ct); el cuadre no generó merma
    const desp = (await authRequest().get('/api/desperdicios')).body;
    expect(desp).toHaveLength(1);
    expect(desp[0].cantidad).toBe(2);
  });

  it('T1 — Cadena de custodia: la etiqueta no vendida se cuenta y reingresa en Bodega', async () => {
    const res = await authRequest().get(`/api/etiquetas/trazabilidad/${encodeURIComponent(eC.codigoUnico)}`);
    expect(res.status).toBe(200);
    expect(res.body.etiqueta.codigoUnico).toBe(eC.codigoUnico);

    const trazas = res.body.traza.map((t: any) => ({ evento: t.tipoEvento, usuario: t.usuarioId, ubicacion: t.ubicacion }));
    expect(trazas.map((t: any) => t.evento)).toEqual(['Alistamiento', 'Pesada', 'Reservada para carga', 'Cargada', 'Reingresada']);
    expect(trazas[0].usuario).toBe('u-bod');    // bodeguero alistó
    expect(trazas[2].usuario).toBe('u-log');    // Administración reservó la etiqueta
    expect(trazas[3].usuario).toBe('u-bod');    // Bodega confirmó la carga física
    expect(trazas[4].usuario).toBe('u-bod');    // Bodega contó y recibió el sobrante
    expect(trazas[4].ubicacion).toBe('Bodega Central');
    expect(res.body.guia).toBeTruthy();
    expect(res.body.guia.consecutivo).toMatch(/^GR-/);

    // El despacho (GD-) que transportó la etiqueta queda expuesto en la trazabilidad
    expect(res.body.despacho).toBeTruthy();
    expect(res.body.despacho.consecutivo).toMatch(/^GD-/);
    expect(res.body.despacho.camion.nombre).toBe('Camión 23');
    expect(res.body.despacho.ruta.nombre).toBe('Ruta Heredia Norte');
    expect(res.body.despacho.estado).toBe('Cerrada');
  });

  it('T2 — Cadena de custodia: la etiqueta vendida (A) se detiene en Entregada', async () => {
    const res = await authRequest().get(`/api/etiquetas/trazabilidad/${encodeURIComponent(eA.codigoUnico)}`);
    expect(res.status).toBe(200);
    const trazas = res.body.traza.map((t: any) => t.tipoEvento);
    expect(trazas).toEqual(['Alistamiento', 'Pesada', 'Reservada para carga', 'Cargada', 'Venta FEFO']);
  });

  it('T3 — El kárdex de inventario registra la cadena completa de movimientos', async () => {
    const mov = (await authRequest().get('/api/inventario/movimientos')).body;
    const tipos = [...new Set(mov.map((m: any) => m.tipo))];
    expect(tipos).toContain('Entrada Producción');
    expect(tipos).toContain('Remisión');
    expect(tipos).toContain('Pérdida en Tránsito');
    expect(tipos).toContain('Recepción Bodega');
    expect(tipos).toContain('Carga Camión');
    expect(tipos).toContain('Venta');
    expect(tipos).toContain('Retorno Sobrante Camión');
  });

  it('T4 — Los pesos quedan vinculados a la recepción y alistamiento, y el retorno se cuenta aparte', async () => {
    const res = await authRequest().get('/api/pesos');
    expect(res.status).toBe(200);
    const pesos: any[] = res.body;

    const tipos = pesos.map((p: any) => p.tipoReferencia);
    expect(tipos).toContain('Recepción de Remisión');
    expect(tipos).toContain('Alistamiento');

    // Recepción: conteo de 98 cartones y peso real de 58.8 kg
    const recep = pesos.find((p: any) => p.tipoReferencia === 'Recepción de Remisión');
    expect(recep.pesoReal).toBe(98);
    expect(recep.cantidadUnidades).toBe(98);

    // Alistamiento: peso del lote alistado
    expect(pesos.find((p: any) => p.tipoReferencia === 'Alistamiento').pesoReal).toBe(90);

    // La devolución de ruta se registra mediante conteo independiente de Bodega;
    // no se inventa una lectura de báscula para una confirmación por cantidad.
    expect(pesos.some((p: any) => p.tipoReferencia === 'Carga Camión')).toBe(false);
    expect(pesos.some((p: any) => p.tipoReferencia === 'Cuadre Central')).toBe(false);
  });
});
