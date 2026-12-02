// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import BodegaMovil from '../../src/components/BodegaMovil';
import DespachoMovil from '../../src/components/DespachoMovil';
import type { User } from '../../src/types';

const USUARIO: User = { id: 'u1', name: 'Ana Bodega', email: 'ana@granja.test', role: 'Bodeguero', roles: ['Bodeguero'] };
const respuesta = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => data });
const respuestaRecepciones = (pendientes: unknown[] = []) => respuesta({
  pendientes,
  recientes: [],
  hayMasRecientes: false,
  siguienteOffset: 0,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('operación móvil de Bodega', () => {
  it('cuenta por separado la devolución declarada y confirma el conteo físico de Bodega', async () => {
    const cierre = {
      guiaId: 'guia-1', consecutivo: 'GD-0001', fecha: '2026-11-30T10:00:00Z',
      camionNombre: 'Camión Ruta 1', rutaNombre: 'Ruta Norte',
      productos: [{ producto: 'Huevos Grandes', unidad: 'kg' }],
    };
    const post = vi.fn(async () => respuesta({ success: true, controlCruzado: { diferencias: [] } }));
    let cuerpoPost = '';
    let recibido = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.includes('/api/logistica/bodega/retorno/aceptar-sobrante')) {
        cuerpoPost = String(init.body || '');
        await post();
        recibido = true;
        return respuesta({ success: true, controlCruzado: { diferencias: [] } });
      }
      if (url.includes('/api/logistica/bodega/cierres-ruta-pendientes')) return respuesta(recibido ? [] : [cierre]);
      if (url.includes('/api/logistica/bodega/reconteos-pendientes')) return respuesta({ items: [] });
      if (url.includes('/api/logistica/retornos/pendientes')) return respuesta([]);
      if (url.includes('/api/logistica/guias')) return respuesta([]);
      if (url.includes('/api/operaciones/recepciones/movil')) return respuestaRecepciones();
      return respuesta([]);
    }));

    const user = userEvent.setup();
    render(<BodegaMovil currentUser={USUARIO} />);
    await user.click(await screen.findByRole('button', { name: /Devoluciones de ruta/i }));
    expect(await screen.findByText('Ruta Norte')).toBeTruthy();
    expect(screen.getByText('Camión Ruta 1')).toBeTruthy();
    expect(screen.getByText('Huevos Grandes · kg')).toBeTruthy();
    expect(screen.queryByText(/cantidad devuelta por vendedor/i)).toBeNull();
    const cantidad = screen.getByLabelText('Huevos Grandes · kg');
    await user.type(cantidad, '2');
    await user.click(screen.getByRole('button', { name: 'Guardar conteo y recibir en Bodega' }));

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(cuerpoPost)).toMatchObject({
      guiaId: 'guia-1', conteoPorProducto: [{ producto: 'Huevos Grandes', cantidad: 2 }],
    });
    expect(await screen.findByText('No hay rutas ni devoluciones por recibir')).toBeTruthy();
  });

  it('usa singular en el contador y un aviso correcto para devoluciones anteriores', async () => {
    const retornoAnterior = {
      id: 'retorno-legacy-1', producto: 'Huevos Grandes', cartones: 0, unidad: 'kg',
      cantidadAceptada: 0, cantidadPendiente: 2.5, estado: 'Pendiente', tipo: 'sobrante',
      fecha: '2026-11-30T10:00:00Z', camionNombre: 'Camión 1', rutaNombre: 'Ruta Norte',
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/logistica/retornos/pendientes')) return respuesta([retornoAnterior]);
      if (url.includes('/api/logistica/bodega/cierres-ruta-pendientes')) return respuesta([]);
      if (url.includes('/api/logistica/bodega/reconteos-pendientes')) return respuesta({ items: [] });
      if (url.includes('/api/logistica/guias')) return respuesta([]);
      if (url.includes('/api/operaciones/recepciones/movil')) return respuestaRecepciones();
      return respuesta([]);
    }));

    const user = userEvent.setup();
    render(<BodegaMovil currentUser={USUARIO} />);
    const devoluciones = await screen.findByRole('button', { name: 'Devoluciones de ruta, 1 pendiente' });
    expect(devoluciones).toBeTruthy();
    await user.click(devoluciones);

    const aviso = await screen.findByRole('status');
    expect(aviso.textContent).toContain('Confirma lo que llegó.');
    expect(aviso.textContent).not.toContain('El vendedor ya envió su declaración');
    expect(screen.getByText('Ruta Norte')).toBeTruthy();
  });

  it('distingue una falla al cargar del estado sin recepciones y permite reintentar', async () => {
    let fallar = true;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/operaciones/recepciones/movil')) {
        if (fallar) return respuesta({ error: 'Sin conexión' }, false);
        return respuestaRecepciones();
      }
      if (url.includes('/api/logistica/bodega/reconteos-pendientes')) return respuesta({ items: [] });
      return respuesta([]);
    }));

    const user = userEvent.setup();
    render(<BodegaMovil currentUser={USUARIO} />);
    await user.click(await screen.findByRole('button', { name: /Recepción,/i }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('No se cargaron las recepciones')).toBeTruthy();

    fallar = false;
    await user.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    expect(await screen.findByText('Todo recibido')).toBeTruthy();
  });

  it('permite registrar cero recibido cuando se indica el motivo y confirma el resultado', async () => {
    const post = vi.fn(async () => respuesta({ ok: true }));
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return post();
      if (url.includes('/api/operaciones/recepciones/movil')) return respuestaRecepciones([{
        cargaId: 'c1', granjaId: 'g1', nombreGranja: 'Granja Norte', vehiculo: 'Camión 1',
        fechaSalida: '2026-11-06T10:00:00Z', responsableEntrega: 'Luis',
        items: [{
          id: 't1', cargaId: 'c1', granjaOrigenId: 'g1', fechaSalida: '2026-11-06T10:00:00Z',
          responsableEntrega: 'Luis', vehiculo: 'Camión 1', estado: 'EnTransito', producto: 'Huevos - Grande',
          cantidad: 10, unidad: 'kg', nombreGranja: 'Granja Norte', recibida: false, recepcionId: null,
          cantidadRecibida: null, diferencia: null, motivoDiferencia: null, fechaRecepcion: null,
          responsableRecepcion: null,
        }],
      }]);
      if (url.includes('/api/operaciones/traslados')) return respuesta([{
        id: 't1', cargaId: 'c1', granjaOrigenId: 'g1', fechaSalida: '2026-11-06T10:00:00Z',
        responsableEntrega: 'Luis', vehiculo: 'Camión 1', estado: 'EnTransito',
      }]);
      if (url.includes('/api/granjas')) return respuesta([{ id: 'g1', nombre: 'Granja Norte' }]);
      if (url.includes('/api/inventario/movimientos')) return respuesta([{
        id: 'm1', referencia_id: 't1', tipo: 'Traslado', producto: 'Huevos - Grande', cantidad: 10, unidad: 'kg',
      }]);
      if (url.includes('/api/logistica/bodega/reconteos-pendientes')) return respuesta({ items: [] });
      return respuesta([]);
    }));

    const user = userEvent.setup();
    render(<BodegaMovil currentUser={USUARIO} />);
    await user.click(await screen.findByRole('button', { name: /Recepción,/i }));
    await user.click(await screen.findByRole('button', { name: /Granja Norte.*Camión 1/i }));

    const recibido = await screen.findByLabelText('Peso recibido (kg)');
    expect(screen.getByRole('region', { name: 'Confirmar recepción' })).toBeTruthy();
    await user.type(recibido, '0');
    expect(screen.getByText('Faltan 10.00 kg')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Confirmar recepción/i }) as HTMLButtonElement).disabled).toBe(true);

    await user.selectOptions(screen.getByLabelText('Indica el motivo'), 'no-aparece');
    const confirmar = screen.getByRole('button', { name: /Confirmar recepción/i });
    expect((confirmar as HTMLButtonElement).disabled).toBe(false);
    await user.click(confirmar);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Carga recibida' })).toBeTruthy());
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('carga móvil de Despacho', () => {
  it('muestra un error de conexión y permite volver a cargar los catálogos', async () => {
    let fallar = true;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (fallar) return respuesta({ error: 'Sin conexión' }, false);
      return respuesta([]);
    }));

    const user = userEvent.setup();
    render(<DespachoMovil currentUser={USUARIO} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('No se cargaron los datos de la carga')).toBeTruthy();

    fallar = false;
    await user.click(screen.getByRole('button', { name: 'Intentar de nuevo' }));
    expect(await screen.findByRole('button', { name: /Registrar carga de huevos/i })).toBeTruthy();
  });

  it('presenta el avance correcto al llegar al paso de cantidades', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/granjas')) return respuesta([{ id: 'g1', nombre: 'Granja Norte' }]);
      if (url.includes('/api/galerones')) return respuesta([{ id: 'gal1', granjaId: 'g1', nombre: 'Galpón 1' }]);
      if (url.includes('/api/camiones')) return respuesta([{ id: 'c1', nombre: 'Camión 1' }]);
      return respuesta([]);
    }));

    const user = userEvent.setup();
    render(<DespachoMovil currentUser={USUARIO} />);
    await user.click(await screen.findByRole('button', { name: /Registrar carga de huevos/i }));
    await user.click(await screen.findByRole('button', { name: /Granja Norte/i }));
    await user.click(await screen.findByRole('button', { name: /Galpón 1/i }));

    expect(await screen.findByRole('heading', { name: 'Cantidades de la carga' })).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: 'Paso 3 de 4' })).toBeTruthy();
    expect(screen.getByText(/Registra kilos pesados de huevo/i)).toBeTruthy();

    await user.clear(screen.getByLabelText('Cantidad Huevo grande (kg)'));
    await user.type(screen.getByLabelText('Cantidad Huevo grande (kg)'), '5');
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    await user.click(await screen.findByRole('button', { name: /Camión 1/i }));
    expect(screen.getByRole('region', { name: 'Confirmar carga' })).toBeTruthy();
  });
});



