import { beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { drizzle } from 'drizzle-orm/libsql';
import fs from 'fs';
import path from 'path';
import * as schema from '../src/db/schema.sqlite';
import { abrirClienteDePrueba, ejecutarDdl } from './helpers/db';
import { requestAs } from './helpers/request-as';

let app: Express;
let client: ReturnType<typeof abrirClienteDePrueba>;
const DB_PATH = path.resolve(process.cwd(), '.test-e2e-inventario-alimento.db');

beforeAll(async () => {
  if (fs.existsSync(DB_PATH)) fs.rmSync(DB_PATH, { force: true });
  client = abrirClienteDePrueba(`file:${DB_PATH}`);
  await ejecutarDdl(client);
  for (const [id, name, email, role] of [
    ['admin-alimento', 'Administración', 'admin-alimento@test.local', 'Admin'],
    ['vendedor-alimento', 'Vendedor', 'vendedor-alimento@test.local', 'Vendedor'],
    ['encargado-alimento', 'Encargado de Galerón', 'encargado-alimento@test.local', 'Despachador'],
  ]) {
    await client.execute({ sql: 'INSERT INTO users (id, name, email, role) VALUES (?, ?, ?, ?)', args: [id, name, email, role] });
  }

  const testDb = drizzle(client, { schema });
  const server = await import('../server');
  app = await server.createApp(true, testDb);
});

const admin = () => requestAs(app, 'admin-alimento');
const vendedor = () => requestAs(app, 'vendedor-alimento');
const encargado = () => requestAs(app, 'encargado-alimento');

describe('E2E — roles: recepción, asignación, consumo y revisión administrativa del alimento', () => {
  it('mantiene la cadena de inventario por granja y respeta los límites de cada rol', async () => {
    const granjaCreada = await admin().post('/api/granjas/wizard').send({
      nombre: 'Granja E2E Alimento',
      ubicacion: 'Naranjo, Alajuela',
      tipo_produccion: 'Postura',
      encargadoId: 'encargado-alimento',
      galerones: [{ nombre: 'Galerón E2E', capacidad_maxima: 1200 }],
    }).expect(201);

    const granjas = await admin().get('/api/granjas').expect(200);
    const granja = granjas.body.find((item: any) => item.nombre === 'Granja E2E Alimento');
    expect(granja).toBeDefined();
    const galerones = await admin().get('/api/galerones').expect(200);
    const galeron = galerones.body.find((item: any) => item.granjaId === granja.id && item.nombre === 'Galerón E2E');
    expect(galeron).toBeDefined();
    expect(granjaCreada.body.success).toBe(true);

    const tipo = await admin().post('/api/alimento/tipos').send({ nombre: 'Alimento E2E postura' }).expect(201);
    expect((await encargado().get('/api/alimento/tipos').expect(200)).body.some((item: any) => item.id === tipo.body.id)).toBe(true);
    await vendedor().get('/api/alimento/tipos').expect(403);
    await encargado().post('/api/alimento/tipos').send({ nombre: 'Tipo no autorizado' }).expect(403);

    const recepcion = await encargado().post('/api/alimento/recepciones').send({
      granjaId: granja.id,
      tipoAlimento: tipo.body.nombre,
      cantidadSacos: 5,
      proveedor: 'Proveedor de prueba',
      referencia: 'OC-E2E-001',
    }).expect(201);
    expect(recepcion.body.success).toBe(true);
    expect(recepcion.body.datos.inventarioActualizado).toBe(true);
    await vendedor().post('/api/alimento/recepciones').send({
      granjaId: granja.id, tipoAlimento: tipo.body.nombre, cantidadSacos: 1,
    }).expect(403);

    const solicitud = await admin().get('/api/aprobaciones?estado=Pendiente').expect(200);
    const aprobacion = solicitud.body.find((item: any) => item.id === recepcion.body.id);
    expect(aprobacion).toBeDefined();
    expect(aprobacion.tipo).toBe('RecepcionAlimento');
    expect(aprobacion.estado).toBe('Pendiente');

    const stockInicial = await encargado().get('/api/alimento').expect(200);
    const loteComun = stockInicial.body.find((item: any) => item.id === recepcion.body.datos.inventarioAlimentoId);
    expect(loteComun).toMatchObject({ granjaId: granja.id, tipoAlimento: tipo.body.nombre, unidad: 'sacos', cantidadActual: 5, galeronAsociado: null });
    await vendedor().get('/api/alimento').expect(403);
    await encargado().get('/api/alimento/auditoria').expect(403);

    const recepcionAdmin = await admin().post('/api/alimento/recepciones').send({
      granjaId: granja.id, tipoAlimento: tipo.body.nombre, cantidadSacos: 2,
      proveedor: 'Proveedor Administración', referencia: 'OC-ADMIN-001',
    }).expect(201);
    const recepcionAdminAprobaciones = await admin().get('/api/aprobaciones?estado=Aprobado').expect(200);
    expect(recepcionAdminAprobaciones.body.some((item: any) => item.id === recepcionAdmin.body.id && item.aprobadoPor === 'admin-alimento')).toBe(true);
    const loteAdmin = recepcionAdmin.body.datos.inventarioAlimentoId;
    const asignacionAdmin = await admin().post('/api/alimento/asignaciones').send({
      inventarioAlimentoId: loteAdmin, granjaId: granja.id, galeronId: galeron.id,
      cantidad: 1, unidad: 'sacos',
    }).expect(201);
    expect(asignacionAdmin.body).toMatchObject({ cantidad: 1, saldoComun: 1 });
    await vendedor().post('/api/alimento/asignaciones').send({
      inventarioAlimentoId: loteComun.id, granjaId: granja.id, galeronId: galeron.id,
      cantidad: 1, unidad: 'sacos',
    }).expect(403);
    await encargado().post('/api/alimento').send({
      tipoAlimento: tipo.body.nombre, cantidadRecibida: 1, unidad: 'sacos', responsable: 'encargado-alimento',
    }).expect(403);
    await admin().post('/api/alimento').send({
      tipoAlimento: tipo.body.nombre, cantidadRecibida: 1.5, unidad: 'sacos', responsable: 'Administración',
    }).expect(400);
    const ingresoManual = await admin().post('/api/alimento').send({
      tipoAlimento: tipo.body.nombre, cantidadRecibida: 1, unidad: 'sacos', responsable: 'Administración', siloUbicacion: 'Bodega Alimento',
    }).expect(201);

    await encargado().post('/api/alimento/asignaciones').send({
      inventarioAlimentoId: loteComun.id, granjaId: granja.id, galeronId: galeron.id,
      cantidad: 3.001, unidad: 'sacos',
    }).expect(400);
    const trasCantidadInvalida = await admin().get('/api/alimento').expect(200);
    expect(trasCantidadInvalida.body.find((item: any) => item.id === loteComun.id).cantidadActual).toBe(5);

    const asignacion = await encargado().post('/api/alimento/asignaciones').send({
      inventarioAlimentoId: loteComun.id, granjaId: granja.id, galeronId: galeron.id,
      cantidad: 3, unidad: 'sacos',
    }).expect(201);
    expect(asignacion.body.cantidad).toBe(3);
    expect(asignacion.body.saldoComun).toBe(2);

    const postAsignacion = await admin().get('/api/alimento').expect(200);
    const loteGaleron = postAsignacion.body.find((item: any) => item.id === asignacion.body.inventarioDestinoId);
    expect(loteGaleron).toMatchObject({ granjaId: granja.id, galeronAsociado: galeron.id, cantidadActual: 3, unidad: 'sacos' });
    expect(postAsignacion.body.find((item: any) => item.id === loteComun.id).cantidadActual).toBe(2);

    await encargado().post('/api/alimento/consumo').send({
      inventarioAlimentoId: loteGaleron.id, galeronId: galeron.id,
      cantidadConsumida: 1, unidad: 'sacos', responsable: 'encargado-alimento',
    }).expect(201);

    const stockFinal = await admin().get('/api/alimento').expect(200);
    expect(stockFinal.body.find((item: any) => item.id === loteComun.id).cantidadActual).toBe(2);
    expect(stockFinal.body.find((item: any) => item.id === loteGaleron.id).cantidadActual).toBe(2);
    const movimientos = await admin().get('/api/alimento/consumo').expect(200);
    expect(movimientos.body.some((item: any) => item.inventarioAlimentoId === loteGaleron.id && item.galeronId === galeron.id && item.tipoMovimiento === 'Consumo' && Number(item.cantidadConsumida) === 1)).toBe(true);

    await encargado().post('/api/alimento/conteos').send({
      inventarioAlimentoId: loteGaleron.id, cantidadFisica: 1, responsable: 'encargado-alimento',
      observaciones: 'Conteo de rutina', aplicarAjuste: true, motivoAjuste: 'No autorizado por encargado',
    }).expect(403);
    const ajusteAdmin = await admin().post('/api/alimento/conteos').send({
      inventarioAlimentoId: loteGaleron.id, cantidadFisica: 1, responsable: 'Administración',
      observaciones: 'Segundo conteo confirmado', aplicarAjuste: true, motivoAjuste: 'Diferencia confirmada en verificación independiente',
    }).expect(201);
    expect(ajusteAdmin.body).toMatchObject({ diferencia: -1, ajusteAplicado: true });

    await admin().put(`/api/aprobaciones/${aprobacion.id}`).send({ estado: 'Aprobado' }).expect(200);
    const inventarioRevisado = await admin().get('/api/alimento').expect(200);
    const filasRecepcion = inventarioRevisado.body.filter((item: any) => item.granjaId === granja.id && item.tipoAlimento === tipo.body.nombre);
    expect(filasRecepcion).toHaveLength(4);
    expect(filasRecepcion.reduce((total: number, item: any) => total + Number(item.cantidadActual), 0)).toBe(5);
    const aprobacionesFinales = await admin().get(`/api/aprobaciones?estado=Aprobado`).expect(200);
    expect(aprobacionesFinales.body.some((item: any) => item.id === aprobacion.id && item.aprobadoPor === 'admin-alimento')).toBe(true);

    const auditoria = await admin().get('/api/alimento/auditoria').expect(200);
    expect(auditoria.body.some((item: any) => item.modulo === 'RecepcionAlimento')).toBe(true);
    expect(auditoria.body.some((item: any) => item.modulo === 'TransferenciaAlimento' && item.usuarioId === 'admin-alimento')).toBe(true);
    expect(auditoria.body.some((item: any) => item.modulo === 'InventarioAlimento' && item.referenciaId === ingresoManual.body.id)).toBe(true);
    expect(auditoria.body.some((item: any) => item.modulo === 'ConsumoAlimento' && item.referenciaId === movimientos.body.find((item: any) => item.inventarioAlimentoId === loteGaleron.id)?.id)).toBe(true);
    expect(auditoria.body.some((item: any) => item.modulo === 'AjusteAlimento' && item.referenciaId === loteGaleron.id)).toBe(true);

    const integridad = await admin().get('/api/alimento/f3-integridad').expect(200);
    const saldoConciliado = integridad.body.saldos.find((item: any) => item.id === loteGaleron.id);
    expect(saldoConciliado).toMatchObject({ saldoEsperado: 1, saldoActual: 1, estado: 'Conciliado' });
  });
});
