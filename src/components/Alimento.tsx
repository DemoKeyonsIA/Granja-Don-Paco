import React, { useState, useEffect } from 'react';
import { Wheat, Plus, AlertTriangle, CheckCircle, Droplets, TrendingDown, RefreshCw, X, Package } from 'lucide-react';
import { InventarioAlimento, ConsumoAlimento, User } from '../types';
import { cn } from '../lib/utils';
import { toast } from 'sonner';
import { sessionHeaders } from '../lib/session';

interface Props { currentUser: User; }
type TipoAlimento = { id: string; nombre: string; estado: 'Activo' | 'Archivado' };

export default function Alimento({ currentUser }: Props) {
  const [inventario, setInventario] = useState<InventarioAlimento[]>([]);
  const [consumos, setConsumos] = useState<ConsumoAlimento[]>([]);
  const [alertas, setAlertas] = useState<any>(null);
  const [galerones, setGalerones] = useState<any[]>([]);
  const [granjas, setGranjas] = useState<any[]>([]);
  const [lotesAves, setLotesAves] = useState<any[]>([]);
  const [integridad, setIntegridad] = useState<any>(null);
  const [conteos, setConteos] = useState<any[]>([]);
  const [transferencias, setTransferencias] = useState<any[]>([]);
  const [auditoriaAlimento, setAuditoriaAlimento] = useState<any[]>([]);
  const [tiposAlimento, setTiposAlimento] = useState<TipoAlimento[]>([]);
  // El rol principal determina el alcance; una cuenta de Comercial no obtiene
  // funciones administrativas por un rol extra mal configurado.
  const isAdmin = currentUser.role === 'Admin';
  const [mostrarConteo, setMostrarConteo] = useState(false);
  const [mostrarTransferencia, setMostrarTransferencia] = useState(false);
  const [mostrarRecepcion, setMostrarRecepcion] = useState(false);
  const [mostrarAsignacion, setMostrarAsignacion] = useState(false);
  const [mostrarAjuste, setMostrarAjuste] = useState(false);
  const [formConteo, setFormConteo] = useState({ inventarioAlimentoId: '', cantidadFisica: '', responsable: '', observaciones: '' });
  const [formTransferencia, setFormTransferencia] = useState({ inventarioAlimentoId: '', ubicacionDestino: '', responsable: '', observaciones: '' });
  const [formRecepcion, setFormRecepcion] = useState({ granjaId: '', tipoAlimento: '', cantidadSacos: '', proveedor: '', referencia: '', observaciones: '' });
  const [formAsignacion, setFormAsignacion] = useState({ granjaId: '', inventarioAlimentoId: '', galeronId: '', cantidad: '' });
  const [formAjuste, setFormAjuste] = useState({ inventarioAlimentoId: '', cantidadFisica: '', responsable: currentUser.name || '', observaciones: '', motivoAjuste: '' });
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [isConsumo, setIsConsumo] = useState(false);
  const [tipoMovimientoAlimento, setTipoMovimientoAlimento] = useState<'Consumo' | 'Merma'>('Consumo');
  const [subTab, setSubTab] = useState<'inventario' | 'consumo' | 'alertas'>('inventario');

  const [formInv, setFormInv] = useState({
    tipoAlimento: '', proveedor: '', loteAlimento: '', siloUbicacion: 'Silo 1',
    cantidadRecibida: 0, unidad: 'kg', responsable: '', galeronAsociado: '', loteAvesAsociado: '', referenciaDocumentoOrigen: '', fechaDocumentoOrigen: '', montoDocumentoOrigen: '', monedaDocumentoOrigen: 'CRC'
  });
  const [formCons, setFormCons] = useState({
    inventarioAlimentoId: '', galeronId: '', loteAvesId: '', cantidadConsumida: 0, unidad: 'kg', responsable: '', observaciones: ''
  });

  const cargar = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const headers = sessionHeaders(currentUser.id);
      const [iRes, cRes, aRes, gRes, lRes, f3Res, conteosRes, transferenciasRes, tiposRes, granjasRes, auditoriaRes] = await Promise.all([
        fetch('/api/alimento', { headers }), fetch('/api/alimento/consumo', { headers }), fetch('/api/alimento/alertas', { headers }),
        fetch('/api/galerones', { headers }), fetch('/api/lotes', { headers }), fetch('/api/alimento/f3-integridad', { headers }), fetch('/api/alimento/conteos', { headers }), fetch('/api/alimento/transferencias', { headers }), fetch('/api/alimento/tipos', { headers }),
        fetch('/api/granjas', { headers }), fetch('/api/alimento/auditoria', { headers })
      ]);
      const responses = [iRes, cRes, aRes];
      const failed = responses.find(r => !r.ok);
      if (failed) throw new Error(failed.status === 401 || failed.status === 403
        ? 'No tienes acceso al control de alimento con este perfil.'
        : `No se pudo cargar alimento (${failed.status}).`);
      const [inventarioData, consumosData, alertasData] = await Promise.all(responses.map(r => r.json()));
      const tiposData = await tiposRes.json();
      if (!tiposRes.ok) throw new Error(tiposData.error || `No se pudo cargar el catálogo de alimento (${tiposRes.status}).`);
      const tiposActivos = (Array.isArray(tiposData) ? tiposData : []).filter((tipo: TipoAlimento) => tipo.estado === 'Activo');
      setTiposAlimento(tiposActivos);
      setFormInv(prev => ({ ...prev, tipoAlimento: tiposActivos.some((tipo: TipoAlimento) => tipo.nombre === prev.tipoAlimento) ? prev.tipoAlimento : tiposActivos[0]?.nombre || '' }));
      setInventario(Array.isArray(inventarioData) ? inventarioData : []);
      setConsumos(Array.isArray(consumosData) ? consumosData : []);
      setAlertas(alertasData && typeof alertasData === 'object' ? alertasData : {});
      if (gRes.ok) setGalerones(await gRes.json());
      if (granjasRes.ok) setGranjas(await granjasRes.json());
      if (lRes.ok) setLotesAves(await lRes.json());
      if (f3Res.ok) setIntegridad(await f3Res.json());
      if (conteosRes.ok) { const rows = await conteosRes.json(); setConteos(Array.isArray(rows) ? rows : []); }
      if (transferenciasRes.ok) { const rows = await transferenciasRes.json(); setTransferencias(Array.isArray(rows) ? rows : []); }
      if (auditoriaRes.ok) { const rows = await auditoriaRes.json(); setAuditoriaAlimento(Array.isArray(rows) ? rows : []); }
    } catch (e: any) { const message = e?.message || 'No se pudieron cargar los datos de alimento.'; setLoadError(message); toast.error(message); }
    setLoading(false);
  };

  useEffect(() => { cargar(); }, []);

  const crearInventario = async () => {
    if (!formInv.tipoAlimento || !formInv.cantidadRecibida || !formInv.responsable) return;
    setLoading(true);
    try {
      const res = await fetch('/api/alimento', {
        method: 'POST', headers: sessionHeaders(currentUser.id, true),
        body: JSON.stringify(formInv)
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Error al registrar ingreso'); }
      toast.success('Ingreso de alimento registrado');
      setIsCreating(false);
      setFormInv({ tipoAlimento: tiposAlimento[0]?.nombre || '', proveedor: '', loteAlimento: '', siloUbicacion: 'Silo 1', cantidadRecibida: 0, unidad: 'kg', responsable: '', galeronAsociado: '', loteAvesAsociado: '', referenciaDocumentoOrigen: '', fechaDocumentoOrigen: '', montoDocumentoOrigen: '', monedaDocumentoOrigen: 'CRC' });
      cargar();
    } catch (e: any) { toast.error(e.message); }
    setLoading(false);
  };

  const registrarRecepcion = async () => {
    if (!isAdmin || !formRecepcion.granjaId || !formRecepcion.tipoAlimento || !Number.isSafeInteger(Number(formRecepcion.cantidadSacos)) || Number(formRecepcion.cantidadSacos) <= 0) {
      toast.error('Seleccione granja y alimento, e indique sacos completos.');
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/api/alimento/recepciones', {
        method: 'POST', headers: sessionHeaders(currentUser.id, true),
        body: JSON.stringify({ ...formRecepcion, cantidadSacos: Number(formRecepcion.cantidadSacos) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo registrar la recepción.');
      toast.success('Recepción registrada en el stock común.');
      setFormRecepcion({ granjaId: '', tipoAlimento: tiposAlimento[0]?.nombre || '', cantidadSacos: '', proveedor: '', referencia: '', observaciones: '' });
      setMostrarRecepcion(false);
      await cargar();
    } catch (error: any) { toast.error(error.message || 'No se pudo registrar la recepción.'); }
    setLoading(false);
  };

  const asignarAlimento = async () => {
    const lote = inventario.find(item => item.id === formAsignacion.inventarioAlimentoId);
    const cantidad = Number(formAsignacion.cantidad);
    if (!isAdmin || !lote || !formAsignacion.granjaId || !formAsignacion.galeronId || !Number.isFinite(cantidad) || cantidad <= 0 || cantidad > Number(lote.cantidadActual)) {
      toast.error('Seleccione granja, alimento y galerón; revise que la cantidad no supere el saldo.');
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/api/alimento/asignaciones', {
        method: 'POST', headers: sessionHeaders(currentUser.id, true),
        body: JSON.stringify({ ...formAsignacion, cantidad, unidad: lote.unidad }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo asignar el alimento.');
      toast.success(`${data.cantidad} ${data.unidad} asignados a ${data.galeron}.`);
      setFormAsignacion({ granjaId: '', inventarioAlimentoId: '', galeronId: '', cantidad: '' });
      setMostrarAsignacion(false);
      await cargar();
    } catch (error: any) { toast.error(error.message || 'No se pudo asignar el alimento.'); }
    setLoading(false);
  };

  const aplicarAjusteFisico = async () => {
    if (!isAdmin || !formAjuste.inventarioAlimentoId || formAjuste.cantidadFisica === '' || !formAjuste.responsable.trim() || !formAjuste.observaciones.trim() || !formAjuste.motivoAjuste.trim()) {
      toast.error('Complete lote, cantidad física, responsable, observación y motivo del ajuste.');
      return;
    }
    setLoading(true);
    try {
      const response = await fetch('/api/alimento/conteos', {
        method: 'POST', headers: sessionHeaders(currentUser.id, true),
        body: JSON.stringify({ ...formAjuste, cantidadFisica: Number(formAjuste.cantidadFisica), aplicarAjuste: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'No se pudo aplicar el ajuste.');
      toast.success(data.ajusteAplicado ? `Saldo ajustado por ${data.diferencia} ${data.unidad}; quedó auditado.` : 'El conteo coincide; no fue necesario ajustar el saldo.');
      setFormAjuste({ inventarioAlimentoId: '', cantidadFisica: '', responsable: currentUser.name || '', observaciones: '', motivoAjuste: '' });
      setMostrarAjuste(false);
      await cargar();
    } catch (error: any) { toast.error(error.message || 'No se pudo aplicar el ajuste.'); }
    setLoading(false);
  };

  const registrarConsumo = async () => {
    if (!formCons.inventarioAlimentoId || !formCons.cantidadConsumida || !formCons.responsable || (tipoMovimientoAlimento === 'Merma' && !formCons.observaciones.trim())) { toast.error(tipoMovimientoAlimento === 'Merma' ? 'Seleccione lote, cantidad y responsable; describa la causa de la merma.' : 'Seleccione lote, cantidad y responsable.'); return; }
    setLoading(true);
    try {
      const res = await fetch('/api/alimento/consumo', {
        method: 'POST', headers: sessionHeaders(currentUser.id, true),
        body: JSON.stringify({ ...formCons, tipoMovimiento: tipoMovimientoAlimento })
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error || 'Error al registrar consumo'); }
      toast.success('Consumo registrado');
      setIsConsumo(false);
      setTipoMovimientoAlimento('Consumo');
      setFormCons({ inventarioAlimentoId: '', galeronId: '', loteAvesId: '', cantidadConsumida: 0, unidad: 'kg', responsable: '', observaciones: '' });
      cargar();
    } catch (e: any) { toast.error(e.message); }
    setLoading(false);
  };

  const totalInventario = inventario.filter(i => i.estado === 'Activo').reduce((a, i) => a + Number(i.cantidadActual), 0);
  const lotesDisponibles = lotesAves.filter(l => l.estado === 'Activo' && (!formCons.galeronId || l.galeronId === formCons.galeronId));
  const exportarIntegridad = () => {
    if (!integridad) return;
    const rows = [...(integridad.saldos || []).map((r: any) => ({ grupo: 'Saldo de alimento', ...r })), ...(integridad.pendientes || []).map((r: any) => ({ grupo: 'Datos de trazabilidad pendientes', detalle: r.detalle, tipoAlimento: r.tipo, inventarioId: r.inventarioId, loteAlimento: r.loteAlimento })), ...(integridad.consumosSinDimension || []).map((r: any) => ({ grupo: 'Consumo sin asignación', ...r })), ...conteos.map((c: any) => ({ grupo: 'Conteo físico', fecha: c.fecha, usuarioId: c.usuarioId, detalle: c.motivo, ...(c.conteo || {}) })), ...transferencias.map((t: any) => ({ grupo: 'Transferencia de alimento', fecha: t.fecha, usuarioId: t.usuarioId, detalle: t.motivo, ...(t.traslado || {}) }))];
    const columns = [...new Set(rows.flatMap((r: any) => Object.keys(r)))];
    const cell = (v: any) => { if (typeof v === 'number' && Number.isFinite(v)) return String(v); let s = v == null ? '' : String(v); if (/^[\s\u0000-\u001f]*[=+@\-]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    const csv = `\uFEFF${[columns, ...rows.map((r: any) => columns.map(c => r[c] ?? ''))].map(r => r.map(cell).join(',')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = `integridad-alimento-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const registrarConteoFisico = async () => {
    if (!formConteo.inventarioAlimentoId || formConteo.cantidadFisica === '' || !formConteo.responsable.trim() || !formConteo.observaciones.trim()) { toast.error('Complete lote, cantidad física, responsable y observación.'); return; }
    setLoading(true);
    try {
      const response = await fetch('/api/alimento/conteos', { method: 'POST', headers: sessionHeaders(currentUser.id, true), body: JSON.stringify({ ...formConteo, cantidadFisica: Number(formConteo.cantidadFisica) }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'No se pudo guardar el conteo.');
      toast.success(Math.abs(data.diferencia) > 0.001 ? `Conteo guardado; diferencia de ${data.diferencia} ${data.unidad} requiere revisión.` : 'Conteo físico coincide con el saldo del sistema.');
      setFormConteo({ inventarioAlimentoId: '', cantidadFisica: '', responsable: '', observaciones: '' }); setMostrarConteo(false); await cargar();
    } catch (error: any) { toast.error(error.message || 'No se pudo guardar el conteo.'); }
    setLoading(false);
  };

  const registrarTransferencia = async () => {
    const item = inventario.find(i => i.id === formTransferencia.inventarioAlimentoId);
    if (!item || !formTransferencia.ubicacionDestino || !formTransferencia.responsable.trim()) { toast.error('Seleccione el lote y destino, e indique responsable.'); return; }
    if (item.siloUbicacion === formTransferencia.ubicacionDestino) { toast.error('Seleccione una ubicación diferente a la actual.'); return; }
    setLoading(true);
    try {
      const response = await fetch('/api/alimento/transferencias', { method: 'POST', headers: sessionHeaders(currentUser.id, true), body: JSON.stringify(formTransferencia) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'No se pudo registrar el traslado.');
      toast.success(`Saldo completo trasladado a ${data.traslado.destino}.`);
      setFormTransferencia({ inventarioAlimentoId: '', ubicacionDestino: '', responsable: '', observaciones: '' }); setMostrarTransferencia(false); await cargar();
    } catch (error: any) { toast.error(error.message || 'No se pudo registrar el traslado.'); }
    setLoading(false);
  };

  return (
    <div className="space-y-6">
      {loadError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--brand-danger)', background: 'var(--status-danger-soft)', color: 'var(--text-primary)' }}><span>{loadError}</span><button onClick={cargar} className="font-bold underline">Reintentar</button></div>}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <div className="p-2 rounded-xl" style={{ background: 'color-mix(in srgb, var(--brand-secondary) 10%, transparent)' }}><Wheat className="w-6 h-6" style={{ color: 'var(--brand-secondary)' }} /></div>
          <div>
            <h2 className="text-xl font-black text-neutral-900 dark:text-white">Control de Alimento</h2>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">Inventario, consumo y silos</p>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button onClick={cargar} className="p-2 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 dark:text-neutral-400"><RefreshCw className={cn("w-4 h-4", loading && "animate-spin")} /></button>
          {isAdmin && <>
            <button onClick={() => { setFormRecepcion(prev => ({ ...prev, tipoAlimento: prev.tipoAlimento || tiposAlimento[0]?.nombre || '', granjaId: prev.granjaId || granjas[0]?.id || '' })); setMostrarRecepcion(true); }} className="flex items-center space-x-2 text-white px-3 py-2 rounded-lg text-sm font-bold" style={{ background: 'var(--brand-primary)' }}><Plus className="w-4 h-4" /><span>Registrar recepción</span></button>
            <button onClick={() => { setFormAsignacion(prev => ({ ...prev, granjaId: prev.granjaId || granjas[0]?.id || '' })); setMostrarAsignacion(true); }} className="flex items-center space-x-2 px-3 py-2 rounded-lg text-sm font-bold border border-neutral-300 dark:border-neutral-600"><Package className="w-4 h-4" /><span>Asignar a galerón</span></button>
            <button onClick={() => setMostrarAjuste(true)} className="flex items-center space-x-2 px-3 py-2 rounded-lg text-sm font-bold border border-amber-300 text-amber-900 dark:text-amber-200"><CheckCircle className="w-4 h-4" /><span>Ajuste por conteo</span></button>
          </>}
          {isAdmin && <button onClick={() => setIsCreating(true)} className="flex items-center space-x-2 text-white px-4 py-2 rounded-lg text-sm font-bold" style={{ background: 'var(--brand-secondary)' }}>
            <Plus className="w-4 h-4" /><span>Ingreso manual</span>
          </button>}
          <button onClick={() => setIsConsumo(true)} className="flex items-center space-x-2 text-white px-4 py-2 rounded-lg text-sm font-bold" style={{ background: 'var(--brand-primary)' }}>
            <TrendingDown className="w-4 h-4" /><span>Registrar Consumo</span>
          </button>
        </div>
      </div>

      {/* Resumen cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white dark:bg-neutral-800 p-4 rounded-xl border border-neutral-200 dark:border-neutral-700">
          <p className="text-xs font-bold text-neutral-500 dark:text-neutral-400 uppercase">Stock Total</p>
          <p className="text-2xl font-black mt-1" style={{ color: 'var(--brand-secondary)' }}>{totalInventario.toLocaleString()} kg</p>
        </div>
        <div className="bg-white dark:bg-neutral-800 p-4 rounded-xl border border-neutral-200 dark:border-neutral-700">
          <p className="text-xs font-bold text-neutral-500 dark:text-neutral-400 uppercase">Silos Activos</p>
          <p className="text-2xl font-black text-neutral-900 dark:text-white mt-1">{inventario.filter(i => i.estado === 'Activo').length}</p>
        </div>
        <div className="bg-white dark:bg-neutral-800 p-4 rounded-xl border border-neutral-200 dark:border-neutral-700">
          <p className="text-xs font-bold text-neutral-500 dark:text-neutral-400 uppercase">Bajo Inventario</p>
          <p className="text-2xl font-black text-red-600 dark:text-red-400 mt-1">{alertas?.bajoInventario?.length || 0}</p>
        </div>
      </div>

      <div className="flex border-b border-neutral-200 dark:border-neutral-700 space-x-6">
        {[['inventario', 'Inventario'], ['consumo', 'Consumo'], ['alertas', 'Alertas']].map(([k, l]) => (
          <button key={k} onClick={() => setSubTab(k as any)}
            className={cn("pb-3 text-sm font-bold border-b-2 transition-colors",
              subTab === k ? "text-stone-800 border-b-2" : "text-stone-400 border-transparent hover:text-stone-600")}
              style={subTab === k ? { borderColor: 'var(--brand-secondary)', color: 'var(--brand-secondary-dark)' } : {}}>{l}</button>
        ))}
      </div>

      {subTab === 'inventario' && (
        <>
        {integridad && <section className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900 dark:bg-amber-950/20"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-bold">F3 · Control de alimento y trazabilidad</h3><p className="text-sm">Comprueba recibido menos consumo/merma y compara conteos físicos. No calcula costo.</p></div><div className="flex gap-2"><button type="button" onClick={() => setMostrarConteo(v => !v)} className="rounded-lg border px-3 py-2 text-xs font-bold">{mostrarConteo ? 'Cancelar conteo' : 'Registrar conteo físico'}</button><button type="button" onClick={() => setMostrarTransferencia(v => !v)} className="rounded-lg border px-3 py-2 text-xs font-bold">{mostrarTransferencia ? 'Cancelar traslado' : 'Trasladar lote'}</button><button type="button" onClick={exportarIntegridad} className="rounded-lg border px-3 py-2 text-xs font-bold">Descargar revisión CSV</button></div></div>{mostrarConteo && <div className="grid gap-2 rounded-lg border bg-white p-3 sm:grid-cols-2 dark:bg-neutral-800"><label className="text-xs font-semibold">Lote de alimento<select value={formConteo.inventarioAlimentoId} onChange={e => setFormConteo({ ...formConteo, inventarioAlimentoId: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700"><option value="">Seleccione lote</option>{inventario.map(i => <option key={i.id} value={i.id}>{i.tipoAlimento} · {i.loteAlimento || 'sin lote'} · {i.siloUbicacion}</option>)}</select></label><label className="text-xs font-semibold">Cantidad física ({inventario.find(i => i.id === formConteo.inventarioAlimentoId)?.unidad || 'unidad'})<input type="number" min="0" step="0.001" value={formConteo.cantidadFisica} onChange={e => setFormConteo({ ...formConteo, cantidadFisica: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><label className="text-xs font-semibold">Responsable del conteo<input value={formConteo.responsable} onChange={e => setFormConteo({ ...formConteo, responsable: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><label className="text-xs font-semibold">Observación / referencia del conteo<input value={formConteo.observaciones} onChange={e => setFormConteo({ ...formConteo, observaciones: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><button type="button" disabled={loading} onClick={registrarConteoFisico} className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white sm:col-span-2">Guardar conteo para revisión</button><p className="text-xs text-amber-800 sm:col-span-2">El conteo queda en historial como evidencia observada. No modifica el saldo ni genera un asiento.</p></div>}{mostrarTransferencia && <div className="grid gap-2 rounded-lg border bg-white p-3 sm:grid-cols-2 dark:bg-neutral-800"><label className="text-xs font-semibold">Lote / silo actual<select value={formTransferencia.inventarioAlimentoId} onChange={e => { const item = inventario.find(i => i.id === e.target.value); setFormTransferencia({ ...formTransferencia, inventarioAlimentoId: e.target.value, ubicacionDestino: item?.siloUbicacion === 'Silo 1' ? 'Silo 2' : 'Silo 1' }); }} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700"><option value="">Seleccione lote</option>{inventario.filter(i => i.estado === 'Activo').map(i => <option key={i.id} value={i.id}>{i.tipoAlimento} · {i.loteAlimento || 'sin lote'} · {i.siloUbicacion} · {i.cantidadActual} {i.unidad}</option>)}</select></label><label className="text-xs font-semibold">Destino<select value={formTransferencia.ubicacionDestino} onChange={e => setFormTransferencia({ ...formTransferencia, ubicacionDestino: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700"><option value="">Seleccione ubicación</option>{['Silo 1', 'Silo 2', 'Silo 3', 'Bodega Alimento'].map(s => <option key={s} value={s} disabled={s === inventario.find(i => i.id === formTransferencia.inventarioAlimentoId)?.siloUbicacion}>{s}</option>)}</select></label><label className="text-xs font-semibold">Responsable<input value={formTransferencia.responsable} onChange={e => setFormTransferencia({ ...formTransferencia, responsable: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><label className="text-xs font-semibold">Observaciones<input value={formTransferencia.observaciones} onChange={e => setFormTransferencia({ ...formTransferencia, observaciones: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><button type="button" disabled={loading} onClick={registrarTransferencia} className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white sm:col-span-2">Trasladar saldo completo</button><p className="text-xs text-amber-800 sm:col-span-2">Mueve todo el saldo del registro de lote. No se admite traslado parcial en este flujo y el total global permanece igual.</p></div>}<div className="grid gap-2 sm:grid-cols-5 text-sm"><div className="rounded-lg bg-white p-3 dark:bg-neutral-800"><small>Lotes de alimento</small><b className="block text-xl">{integridad.resumen?.lotesAlimento}</b></div><div className="rounded-lg bg-white p-3 dark:bg-neutral-800"><small>Saldos con diferencia</small><b className="block text-xl">{integridad.resumen?.saldosConDiferencia}</b></div><div className="rounded-lg bg-white p-3 dark:bg-neutral-800"><small>Ingresos con datos pendientes</small><b className="block text-xl">{integridad.resumen?.ingresosConDatosTrazabilidadPendientes}</b></div><div className="rounded-lg bg-white p-3 dark:bg-neutral-800"><small>Consumos sin galerón/lote</small><b className="block text-xl">{integridad.resumen?.consumosSinAsignacionCompleta}</b></div><div className="rounded-lg bg-white p-3 dark:bg-neutral-800"><small>Sin soporte de compra</small><b className="block text-xl">{integridad.resumen?.sinDocumentoCompra}</b></div></div>{integridad.saldos?.some((x: any) => x.estado !== 'Conciliado') && <details className="rounded-lg border bg-white p-3 dark:bg-neutral-800"><summary className="cursor-pointer text-sm font-bold">Revisar lotes con diferencia de saldo</summary><ul className="mt-2 space-y-1 text-xs">{integridad.saldos.filter((x: any) => x.estado !== 'Conciliado').slice(0, 50).map((x: any) => <li key={x.id}>{x.tipoAlimento} · lote {x.loteAlimento || 'sin lote'} · esperado {x.saldoEsperado} {x.unidad} / actual {x.saldoActual} {x.unidad} · diferencia {x.diferencia}</li>)}</ul></details>}<details className="rounded-lg border bg-white p-3 dark:bg-neutral-800"><summary className="cursor-pointer text-sm font-bold">Historial de traslados ({transferencias.length})</summary>{transferencias.length ? <div className="mt-2 space-y-2">{transferencias.slice(0, 20).map(t => <div key={t.id} className="border-b pb-2 text-xs"><b>{t.traslado?.loteAlimento || t.traslado?.alimento}</b> · {t.traslado?.origen} → {t.traslado?.destino} · {t.traslado?.saldoTrasladado} {t.traslado?.unidad} · {t.traslado?.responsable} · {new Date(t.fecha).toLocaleString()}</div>)}</div> : <p className="mt-2 text-xs text-neutral-500">Aún no hay traslados.</p>}</details><details className="rounded-lg border bg-white p-3 dark:bg-neutral-800"><summary className="cursor-pointer text-sm font-bold">Historial de conteos físicos ({conteos.length})</summary>{conteos.length ? <div className="mt-2 space-y-2">{conteos.slice(0, 20).map(c => <div key={c.id} className="flex flex-wrap justify-between gap-2 border-b pb-2 text-xs"><span>{c.conteo?.loteAlimento || c.conteo?.inventarioAlimentoId} · {c.conteo?.cantidadFisica} {c.conteo?.unidad} contado por {c.conteo?.responsable} · {new Date(c.fecha).toLocaleString()}</span><b className={Math.abs(Number(c.conteo?.diferencia || 0)) > 0.001 ? 'text-amber-700' : 'text-green-700'}>Diferencia {c.conteo?.diferencia} {c.conteo?.unidad}</b></div>)}</div> : <p className="mt-2 text-xs text-neutral-500">Aún no se han guardado conteos físicos.</p>}</details><p className="text-xs text-amber-900 dark:text-amber-200">El monto de factura se conserva como fuente. Falta que el CPA defina su tratamiento para el costo de producción; no se calcula automáticamente.</p></section>}
        <div className="bg-white dark:bg-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-700 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-neutral-50 dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-700">
              <tr><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Tipo / proveedor</th><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Lote / ubicación</th><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Galerón / lote aves</th><th className="px-4 py-3 text-right font-bold text-neutral-600 dark:text-neutral-400">Recibido</th><th className="px-4 py-3 text-right font-bold text-neutral-600 dark:text-neutral-400">Actual</th><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Estado</th></tr>
            </thead>
            <tbody>
              {inventario.map(i => (
                <tr key={i.id} className="border-b border-neutral-100 dark:border-neutral-700">
                  <td className="px-4 py-3 font-medium text-neutral-900 dark:text-white">{i.tipoAlimento}<small className="block text-neutral-500">{i.proveedor || 'Proveedor no registrado'}</small></td>
                  <td className="px-4 py-3 text-neutral-500 dark:text-neutral-400">{i.loteAlimento || 'Lote no registrado'}<small className="block">{i.siloUbicacion || 'Ubicación sin registrar'}</small><small className="block">{i.referenciaDocumentoOrigen ? `${i.referenciaDocumentoOrigen} · ${i.monedaDocumentoOrigen} ${Number(i.montoDocumentoOrigen).toLocaleString()}` : 'Sin soporte de compra'}</small></td>
                  <td className="px-4 py-3 text-neutral-500 dark:text-neutral-400">{galerones.find(g => g.id === i.galeronAsociado)?.nombre || 'Stock común'}<small className="block">{lotesAves.find(l => l.id === i.loteAvesAsociado)?.linea_genetica || ''}</small></td>
                  <td className="px-4 py-3 text-right text-neutral-900 dark:text-white">{Number(i.cantidadRecibida).toLocaleString()} {i.unidad}</td>
                  <td className={cn("px-4 py-3 text-right font-bold", i.cantidadActual < i.cantidadRecibida * 0.2 ? "text-red-600 dark:text-red-400" : "text-green-600 dark:text-green-400")}>
                    {Number(i.cantidadActual).toLocaleString()} {i.unidad}
                  </td>
                  <td className="px-4 py-3"><span className={cn("px-2 py-1 rounded-full text-xs font-bold", i.estado === 'Activo' ? "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300" : "bg-neutral-100 text-neutral-600 dark:bg-neutral-700 dark:text-neutral-300")}>{i.estado}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {inventario.length === 0 && <p className="p-6 text-center text-neutral-400 dark:text-neutral-500">Sin inventario de alimento</p>}
        </div>
        {isAdmin && <details className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-700 dark:bg-neutral-800">
          <summary className="cursor-pointer font-bold">Auditoría y trazabilidad ({auditoriaAlimento.length})</summary>
          <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">Ingresos, asignaciones, consumos, mermas, conteos y ajustes quedan registrados con usuario, fecha y saldo anterior/posterior.</p>
          {auditoriaAlimento.length ? <div className="mt-4 max-h-[28rem] space-y-2 overflow-y-auto">
            {auditoriaAlimento.slice(0, 100).map(row => {
              const item = inventario.find(i => i.id === row.referenciaId || i.id === row.despues?.inventarioAlimentoId);
              const before = row.antes && typeof row.antes === 'object' ? row.antes : {};
              const after = row.despues && typeof row.despues === 'object' ? row.despues : {};
              const balanceBefore = before.saldo ?? before.cantidadSistema ?? before.cantidadActual;
              const balanceAfter = after.saldo ?? after.saldoDespues ?? after.cantidadFisica ?? after.cantidadActual ?? after.cantidadSacos;
              return <details key={row.id} className="rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-700">
                <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <span className="font-semibold">{row.accion} · {after.alimento || after.tipoAlimento || item?.tipoAlimento || row.modulo}</span>
                  <span className="text-xs text-neutral-500">{row.fecha ? new Date(row.fecha).toLocaleString() : 'Fecha no disponible'} · {row.usuarioId || 'Usuario no identificado'}</span>
                </summary>
                <div className="mt-2 grid gap-1 text-xs text-neutral-600 dark:text-neutral-300 sm:grid-cols-2">
                  <span>Módulo: {row.modulo}</span>
                  {row.referenciaId && <span>Referencia: {row.referenciaId}</span>}
                  {balanceBefore !== undefined && <span>Antes: {Number(balanceBefore).toLocaleString()} {before.unidad || after.unidad || ''}</span>}
                  {balanceAfter !== undefined && <span>Después: {Number(balanceAfter).toLocaleString()} {after.unidad || before.unidad || ''}</span>}
                  {row.motivo && <span className="sm:col-span-2">Motivo: {row.motivo}</span>}
                </div>
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer text-neutral-500">Ver datos completos del cambio</summary>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2"><pre className="overflow-auto rounded bg-neutral-50 p-2 dark:bg-neutral-900">{JSON.stringify(row.antes, null, 2) || 'Sin saldo anterior'}</pre><pre className="overflow-auto rounded bg-neutral-50 p-2 dark:bg-neutral-900">{JSON.stringify(row.despues, null, 2) || 'Sin saldo posterior'}</pre></div>
                </details>
              </details>;
            })}
          </div> : <p className="mt-3 text-sm text-neutral-500">Aún no hay movimientos auditados de alimento.</p>}
          {auditoriaAlimento.length > 100 && <p className="mt-2 text-xs text-neutral-500">Se muestran los 100 movimientos más recientes.</p>}
        </details>}
        </>
      )}

      {subTab === 'consumo' && (
        <div className="bg-white dark:bg-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-700 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-neutral-50 dark:bg-neutral-900 border-b border-neutral-200 dark:border-neutral-700">
              <tr><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Fecha</th><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Movimiento / alimento</th><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Galerón / lote de aves</th><th className="px-4 py-3 text-right font-bold text-neutral-600 dark:text-neutral-400">Cantidad</th><th className="px-4 py-3 text-left font-bold text-neutral-600 dark:text-neutral-400">Responsable</th></tr>
            </thead>
            <tbody>
              {consumos.map(c => (
                <tr key={c.id} className="border-b border-neutral-100 dark:border-neutral-700">
                  <td className="px-4 py-3 text-neutral-500 dark:text-neutral-400">{c.fecha}</td>
                  <td className="px-4 py-3 font-medium text-neutral-900 dark:text-white">{c.tipoMovimiento === 'Merma' ? 'Merma · ' : 'Consumo · '}{inventario.find(i => i.id === c.inventarioAlimentoId)?.tipoAlimento || 'Inventario no asociado'}<small className="block text-neutral-500">{inventario.find(i => i.id === c.inventarioAlimentoId)?.loteAlimento || 'Sin lote de proveedor'} · {c.observaciones || ''}</small></td>
                  <td className="px-4 py-3 text-neutral-500 dark:text-neutral-400">{galerones.find(g => g.id === c.galeronId)?.nombre || 'Sin galerón'}<small className="block">{lotesAves.find(l => l.id === c.loteAvesId)?.linea_genetica || 'Sin lote aves'}</small></td>
                  <td className="px-4 py-3 text-right font-medium text-neutral-900 dark:text-white">{Number(c.cantidadConsumida)} {c.unidad}</td>
                  <td className="px-4 py-3 text-neutral-500 dark:text-neutral-400">{c.responsable}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {consumos.length === 0 && <p className="p-6 text-center text-neutral-400 dark:text-neutral-500">Sin consumos registrados</p>}
        </div>
      )}

      {subTab === 'alertas' && (
        <div className="space-y-3">
          {alertas?.bajoInventario?.map((i: any) => (
            <div key={i.id} className="bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 rounded-xl p-4 flex items-center space-x-3">
              <AlertTriangle className="w-5 h-5 shrink-0" style={{ color: 'var(--brand-secondary)' }} />
              <div><p className="font-bold text-stone-800">{i.tipoAlimento} — {i.siloUbicacion}</p>
                <p className="text-sm" style={{ color: 'var(--brand-secondary)' }}>Stock: {Number(i.cantidadActual)} {i.unidad} ({Math.round((i.cantidadActual / i.cantidadRecibida) * 100)}%)</p></div>
            </div>
          ))}
          {(!alertas?.bajoInventario || alertas.bajoInventario.length === 0) && (
            <div className="bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-700 rounded-xl p-6 text-center">
              <CheckCircle className="w-10 h-10 text-green-500 dark:text-green-400 mx-auto mb-2" />
              <p className="font-bold text-green-800 dark:text-green-300">Todos los silos con stock suficiente</p>
            </div>
          )}
        </div>
      )}

      {mostrarRecepcion && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="recepcion-alimento-admin-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-neutral-800">
            <div className="mb-4 flex items-center justify-between"><h3 id="recepcion-alimento-admin-title" className="text-lg font-bold">Registrar recepción de alimento</h3><button type="button" aria-label="Cerrar" onClick={() => setMostrarRecepcion(false)}><X className="h-5 w-5" /></button></div>
            <p className="mb-4 text-sm text-neutral-500">La recepción queda en el stock común con fecha, usuario y referencia de compra.</p>
            <div className="space-y-3">
              <label className="block text-sm font-semibold">Granja<select value={formRecepcion.granjaId} onChange={e => setFormRecepcion({ ...formRecepcion, granjaId: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700"><option value="">Seleccione granja</option>{granjas.filter(g => g.estado !== 'Archivado').map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}</select></label>
              <label className="block text-sm font-semibold">Tipo de alimento<select value={formRecepcion.tipoAlimento} onChange={e => setFormRecepcion({ ...formRecepcion, tipoAlimento: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700"><option value="">Seleccione alimento</option>{tiposAlimento.map(t => <option key={t.id} value={t.nombre}>{t.nombre}</option>)}</select></label>
              <label className="block text-sm font-semibold">Sacos recibidos<input type="number" min="1" step="1" inputMode="numeric" value={formRecepcion.cantidadSacos} onChange={e => setFormRecepcion({ ...formRecepcion, cantidadSacos: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <label className="block text-sm font-semibold">Proveedor<input value={formRecepcion.proveedor} onChange={e => setFormRecepcion({ ...formRecepcion, proveedor: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <label className="block text-sm font-semibold">Factura o referencia<input value={formRecepcion.referencia} onChange={e => setFormRecepcion({ ...formRecepcion, referencia: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <label className="block text-sm font-semibold">Observaciones<textarea value={formRecepcion.observaciones} onChange={e => setFormRecepcion({ ...formRecepcion, observaciones: e.target.value })} rows={2} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <button type="button" disabled={loading || !formRecepcion.granjaId || !formRecepcion.tipoAlimento || !Number.isSafeInteger(Number(formRecepcion.cantidadSacos)) || Number(formRecepcion.cantidadSacos) <= 0} onClick={registrarRecepcion} className="w-full rounded-lg py-3 font-bold text-white disabled:opacity-50" style={{ background: 'var(--brand-primary)' }}>{loading ? 'Guardando…' : 'Guardar recepción'}</button>
            </div>
          </section>
        </div>
      )}

      {mostrarAsignacion && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="asignacion-alimento-admin-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-neutral-800">
            <div className="mb-4 flex items-center justify-between"><h3 id="asignacion-alimento-admin-title" className="text-lg font-bold">Asignar alimento a un galerón</h3><button type="button" aria-label="Cerrar" onClick={() => setMostrarAsignacion(false)}><X className="h-5 w-5" /></button></div>
            <div className="space-y-3">
              <label className="block text-sm font-semibold">Granja<select value={formAsignacion.granjaId} onChange={e => setFormAsignacion({ ...formAsignacion, granjaId: e.target.value, inventarioAlimentoId: '', galeronId: '' })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700"><option value="">Seleccione granja</option>{granjas.filter(g => g.estado !== 'Archivado').map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}</select></label>
              <label className="block text-sm font-semibold">Alimento disponible<select value={formAsignacion.inventarioAlimentoId} onChange={e => setFormAsignacion({ ...formAsignacion, inventarioAlimentoId: e.target.value, cantidad: '' })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700"><option value="">Seleccione lote</option>{inventario.filter(i => i.estado === 'Activo' && !i.galeronAsociado && Number(i.cantidadActual) > 0 && (!i.granjaId || i.granjaId === formAsignacion.granjaId)).map(i => <option key={i.id} value={i.id}>{i.tipoAlimento} · {i.loteAlimento || 'sin lote'} · {i.cantidadActual} {i.unidad}</option>)}</select></label>
              <label className="block text-sm font-semibold">Galerón<select value={formAsignacion.galeronId} onChange={e => setFormAsignacion({ ...formAsignacion, galeronId: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700"><option value="">Seleccione galerón</option>{galerones.filter(g => g.granjaId === formAsignacion.granjaId && g.estado !== 'Archivado').map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}</select></label>
              <label className="block text-sm font-semibold">Cantidad ({inventario.find(i => i.id === formAsignacion.inventarioAlimentoId)?.unidad || 'sacos'})<input type="number" min="0.001" step={inventario.find(i => i.id === formAsignacion.inventarioAlimentoId)?.unidad === 'sacos' ? '1' : '0.001'} value={formAsignacion.cantidad} onChange={e => setFormAsignacion({ ...formAsignacion, cantidad: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <button type="button" disabled={loading || !formAsignacion.granjaId || !formAsignacion.inventarioAlimentoId || !formAsignacion.galeronId || !formAsignacion.cantidad} onClick={asignarAlimento} className="w-full rounded-lg py-3 font-bold text-white disabled:opacity-50" style={{ background: 'var(--brand-primary)' }}>{loading ? 'Guardando…' : 'Confirmar asignación'}</button>
            </div>
          </section>
        </div>
      )}

      {mostrarAjuste && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="ajuste-alimento-admin-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-neutral-800">
            <div className="mb-4 flex items-center justify-between"><h3 id="ajuste-alimento-admin-title" className="text-lg font-bold">Ajustar según conteo físico</h3><button type="button" aria-label="Cerrar" onClick={() => setMostrarAjuste(false)}><X className="h-5 w-5" /></button></div>
            <p className="mb-4 text-sm text-neutral-500">El saldo solo cambiará después de guardar la cantidad contada y el motivo. El sistema conservará el antes y el después.</p>
            <div className="space-y-3">
              <label className="block text-sm font-semibold">Lote<select value={formAjuste.inventarioAlimentoId} onChange={e => setFormAjuste({ ...formAjuste, inventarioAlimentoId: e.target.value, cantidadFisica: '' })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700"><option value="">Seleccione lote</option>{inventario.filter(i => i.estado === 'Activo').map(i => <option key={i.id} value={i.id}>{i.tipoAlimento} · {i.loteAlimento || 'sin lote'} · {i.siloUbicacion} · {i.cantidadActual} {i.unidad}</option>)}</select></label>
              <label className="block text-sm font-semibold">Cantidad contada ({inventario.find(i => i.id === formAjuste.inventarioAlimentoId)?.unidad || 'unidad'})<input type="number" min="0" step={inventario.find(i => i.id === formAjuste.inventarioAlimentoId)?.unidad === 'sacos' ? '1' : '0.001'} value={formAjuste.cantidadFisica} onChange={e => setFormAjuste({ ...formAjuste, cantidadFisica: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <label className="block text-sm font-semibold">Responsable del conteo<input value={formAjuste.responsable} onChange={e => setFormAjuste({ ...formAjuste, responsable: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <label className="block text-sm font-semibold">Observación del conteo<input value={formAjuste.observaciones} onChange={e => setFormAjuste({ ...formAjuste, observaciones: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <label className="block text-sm font-semibold">Motivo del ajuste<input value={formAjuste.motivoAjuste} onChange={e => setFormAjuste({ ...formAjuste, motivoAjuste: e.target.value })} className="mt-1 w-full rounded-lg border p-3 dark:bg-neutral-700" /></label>
              <button type="button" disabled={loading || !formAjuste.inventarioAlimentoId || formAjuste.cantidadFisica === '' || !formAjuste.responsable.trim() || !formAjuste.observaciones.trim() || !formAjuste.motivoAjuste.trim()} onClick={aplicarAjusteFisico} className="w-full rounded-lg bg-amber-700 py-3 font-bold text-white disabled:opacity-50">{loading ? 'Guardando…' : 'Guardar conteo y ajuste auditado'}</button>
            </div>
          </section>
        </div>
      )}

      {/* Modal crear inventario */}
      {isCreating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 w-full max-w-md shadow-2xl">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-lg text-neutral-900 dark:text-white">Ingreso de Alimento</h3>
              <button onClick={() => setIsCreating(false)}><X className="w-5 h-5 text-neutral-500 dark:text-neutral-400" /></button>
            </div>
            <div className="space-y-3">
              <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Tipo de Alimento *</label>
                <select required value={formInv.tipoAlimento} onChange={e => setFormInv({ ...formInv, tipoAlimento: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white">
                  <option value="">Seleccione un tipo</option>
                  {tiposAlimento.map(t => <option key={t.id} value={t.nombre}>{t.nombre}</option>)}
                </select></div>
              {tiposAlimento.length === 0 && <p className="text-sm text-amber-800 dark:text-amber-200">Agrega y activa un tipo de alimento en Administración → Configuración para habilitar nuevos ingresos.</p>}
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Proveedor</label>
                  <input value={formInv.proveedor} onChange={e => setFormInv({ ...formInv, proveedor: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" /></div>
                <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Lote</label>
                  <input value={formInv.loteAlimento} onChange={e => setFormInv({ ...formInv, loteAlimento: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" /></div>
              </div>
              <div className="grid grid-cols-2 gap-3"><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400">Asignar a galerón (opcional)<select value={formInv.galeronAsociado} onChange={e => setFormInv({ ...formInv, galeronAsociado: e.target.value, loteAvesAsociado: '' })} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:bg-neutral-700"><option value="">Stock común</option>{galerones.map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}</select></label><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400">Lote de aves (opcional)<select value={formInv.loteAvesAsociado} onChange={e => setFormInv({ ...formInv, loteAvesAsociado: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:bg-neutral-700"><option value="">Sin asignar</option>{lotesAves.filter(l => l.estado === 'Activo' && (!formInv.galeronAsociado || l.galeronId === formInv.galeronAsociado)).map(l => <option key={l.id} value={l.id}>{l.linea_genetica} · {l.fecha_ingreso}</option>)}</select></label></div>
              <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">Soporte de compra (opcional)</summary><p className="mt-1 text-xs text-neutral-500">Capture el dato tal como aparece en la factura del proveedor. El sistema no calcula costo unitario ni tratamiento de impuestos.</p><div className="mt-2 grid grid-cols-2 gap-3"><label className="text-xs font-semibold">Número/referencia<input value={formInv.referenciaDocumentoOrigen} onChange={e => setFormInv({ ...formInv, referenciaDocumentoOrigen: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><label className="text-xs font-semibold">Fecha<input type="date" value={formInv.fechaDocumentoOrigen} onChange={e => setFormInv({ ...formInv, fechaDocumentoOrigen: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><label className="text-xs font-semibold">Monto total documento<input type="number" min="0" step="0.01" value={formInv.montoDocumentoOrigen} onChange={e => setFormInv({ ...formInv, montoDocumentoOrigen: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700" /></label><label className="text-xs font-semibold">Moneda<select value={formInv.monedaDocumentoOrigen} onChange={e => setFormInv({ ...formInv, monedaDocumentoOrigen: e.target.value })} className="mt-1 w-full rounded-lg border p-2 text-sm dark:bg-neutral-700"><option value="CRC">CRC</option><option value="USD">USD</option><option value="EUR">EUR</option></select></label></div></details>
              <div className="grid grid-cols-2 gap-3">
                <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Silo/Ubicación</label>
                  <select value={formInv.siloUbicacion} onChange={e => setFormInv({ ...formInv, siloUbicacion: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white">
                    {['Silo 1', 'Silo 2', 'Silo 3', 'Bodega Alimento'].map(s => <option key={s}>{s}</option>)}
                  </select></div>
                <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Cantidad (kg) *</label>
                  <input type="number" value={formInv.cantidadRecibida || ''} onChange={e => setFormInv({ ...formInv, cantidadRecibida: Number(e.target.value) })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" /></div>
              </div>
              <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Responsable *</label>
                <input value={formInv.responsable} onChange={e => setFormInv({ ...formInv, responsable: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" /></div>
              <button onClick={crearInventario} disabled={!tiposAlimento.length || !formInv.tipoAlimento} className="w-full text-white py-2.5 rounded-lg font-bold disabled:cursor-not-allowed disabled:opacity-50" style={{ background: 'var(--brand-secondary)' }}>Registrar Ingreso</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal consumo */}
      {isConsumo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white dark:bg-neutral-800 rounded-2xl p-6 w-full max-w-md shadow-2xl">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-lg text-neutral-900 dark:text-white">{tipoMovimientoAlimento === 'Merma' ? 'Registrar merma de alimento' : 'Registrar Consumo'}</h3>
              <button onClick={() => setIsConsumo(false)}><X className="w-5 h-5 text-neutral-500 dark:text-neutral-400" /></button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setTipoMovimientoAlimento('Consumo')} className={cn('rounded-lg border px-3 py-2 text-sm font-bold', tipoMovimientoAlimento === 'Consumo' && 'border-blue-500 bg-blue-50 dark:bg-blue-950/40')}>Consumo</button><button type="button" onClick={() => setTipoMovimientoAlimento('Merma')} className={cn('rounded-lg border px-3 py-2 text-sm font-bold', tipoMovimientoAlimento === 'Merma' && 'border-amber-500 bg-amber-50 dark:bg-amber-950/40')}>Merma</button></div>
              <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Inventario *</label>
                <select value={formCons.inventarioAlimentoId} onChange={e => { const item = inventario.find(i => i.id === e.target.value); setFormCons({ ...formCons, inventarioAlimentoId: e.target.value, unidad: item?.unidad || 'kg' }); }} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white">
                  <option value="">Seleccionar...</option>
                  {inventario.filter(i => i.estado === 'Activo').map(i => <option key={i.id} value={i.id}>{i.tipoAlimento} — lote {i.loteAlimento || 'sin lote'} · {i.siloUbicacion} ({i.cantidadActual} {i.unidad})</option>)}
                </select></div>
              <div className="grid grid-cols-2 gap-3"><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400">Galerón<select value={formCons.galeronId} onChange={e => setFormCons({ ...formCons, galeronId: e.target.value, loteAvesId: '' })} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:bg-neutral-700"><option value="">Seleccione</option>{galerones.map(g => <option key={g.id} value={g.id}>{g.nombre}</option>)}</select></label><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400">Lote de aves<select value={formCons.loteAvesId} onChange={e => setFormCons({ ...formCons, loteAvesId: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2 text-sm dark:bg-neutral-700"><option value="">Seleccione</option>{lotesDisponibles.map(l => <option key={l.id} value={l.id}>{l.linea_genetica} · {l.fecha_ingreso}</option>)}</select></label></div>
              <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Cantidad Consumida ({formCons.unidad}) *</label>
                <input type="number" value={formCons.cantidadConsumida || ''} onChange={e => setFormCons({ ...formCons, cantidadConsumida: Number(e.target.value) })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" /></div>
              <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">Responsable *</label>
                <input value={formCons.responsable} onChange={e => setFormCons({ ...formCons, responsable: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" /></div>
              <div><label className="block text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-1">{tipoMovimientoAlimento === 'Merma' ? 'Causa / observación *' : 'Observaciones'}</label><textarea value={formCons.observaciones} onChange={e => setFormCons({ ...formCons, observaciones: e.target.value })} className="w-full border border-neutral-200 dark:border-neutral-600 rounded-lg px-3 py-2 text-sm bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white" rows={2} /></div>
              <button onClick={registrarConsumo} className="w-full text-white py-2.5 rounded-lg font-bold" style={{ background: tipoMovimientoAlimento === 'Merma' ? 'var(--brand-secondary)' : 'var(--brand-primary)' }}>{tipoMovimientoAlimento === 'Merma' ? 'Guardar merma' : 'Registrar Consumo'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
