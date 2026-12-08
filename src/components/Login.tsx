import React, { useState } from 'react';
import { LogIn, AlertCircle, Hexagon } from 'lucide-react';
import { Spinner } from './Spinner';
import { saveSession } from '../lib/session';
import { toast } from 'sonner';
import { User } from '../types';

interface LoginProps {
  onLogin: (user: User) => void;
}

const DEMO_ACCOUNTS = [
  'admin@granja.com',
  'facturacion@granja.com',
  'vendedor@granja.com',
  'socio@granja.com',
  'bodega@granja.com',
  'despacho@granja.com',
  'camionero@granja.com',
];

export default function Login({ onLogin }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [remember, setRemember] = useState(true);
  const [faceMood, setFaceMood] = useState<'idle' | 'email' | 'password' | 'checking' | 'success' | 'error'>('idle');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    setFaceMood('checking');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `Credenciales incorrectas. Accesos demo (Clave: 1234): ${DEMO_ACCOUNTS.join(', ')}`);
      }
      saveSession({ token: data.token, user: data.user }, remember);
      setFaceMood('success');
      await new Promise(resolve => window.setTimeout(resolve, 420));
      onLogin(data.user);
    } catch (err: any) {
      setError(err.message || 'Error al iniciar sesión');
      setFaceMood('error');
    } finally {
      setLoading(false);
    }
  };

  const autofill = (roleEmail: string) => {
    setEmail(roleEmail);
    setPassword('1234');
    setError(null);
    setFaceMood('idle');
  };

  const clearError = () => {
    if (error) setError(null);
    if (faceMood === 'error') setFaceMood('idle');
  };

  return (
    <div className="pinar-login-screen">
      <header className="pinar-auth-brandbar">
        <div className="pinar-auth-brand">
          <img
            src="/granja-don-paco-logo.png"
            alt=""
            width={48}
            height={48}
            draggable={false}
            className="pinar-auth-logo"
          />
          <div>
            <p>Granja Don Paco</p>
            <span>Operación avícola</span>
          </div>
        </div>
      </header>

      <main className="pinar-auth-stage">
        <section className="pinar-login-card" aria-labelledby="login-title">
          <div className="pinar-login-content">
            <div className="pinar-login-heading">
              <LoginFace mood={faceMood} />
              <h1 id="login-title">Inicie sesión</h1>
              <p>Ingrese con su cuenta para continuar.</p>
            </div>
          <form onSubmit={handleSubmit} className="pinar-login-form space-y-5">
            {error && (
              <div className="bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 p-4 rounded-xl text-sm border border-red-100 dark:border-red-800/30 flex items-start animate-in fade-in zoom-in-95">
                <AlertCircle className="w-5 h-5 mr-2 shrink-0 mt-0.5" />
                <p>{error}</p>
              </div>
            )}
            
            <div>
              <label htmlFor="login-email" className="block text-sm font-semibold text-stone-600 dark:text-stone-400 mb-1.5">Correo Electrónico</label>
              <input 
                id="login-email"
                type="email"
                value={email}
                onChange={e => { setEmail(e.target.value); clearError(); }}
                onFocus={() => { if (!error && !loading) setFaceMood('email'); }}
                onBlur={() => { if (!error && !loading) setFaceMood('idle'); }}
                aria-invalid={Boolean(error)}
                className="w-full rounded-xl border border-stone-200 dark:border-neutral-600 px-4 py-3 text-stone-800 dark:text-white bg-stone-50 dark:bg-neutral-700/50 focus:border-transparent focus:ring-2 transition-all outline-none"
                style={{ '--tw-ring-color': 'color-mix(in srgb, var(--brand-primary) 30%, transparent)' } as any}
                placeholder="usuario@granja.com"
                required
              />
            </div>
            
            <div>
              <label htmlFor="login-password" className="block text-sm font-semibold text-stone-600 dark:text-stone-400 mb-1.5">Contraseña</label>
              <input 
                id="login-password"
                type="password"
                value={password}
                onChange={e => { setPassword(e.target.value); clearError(); }}
                onFocus={() => { if (!error && !loading) setFaceMood('password'); }}
                onBlur={() => { if (!error && !loading) setFaceMood('idle'); }}
                aria-invalid={Boolean(error)}
                className="w-full rounded-xl border border-stone-200 dark:border-neutral-600 px-4 py-3 text-stone-800 dark:text-white bg-stone-50 dark:bg-neutral-700/50 focus:border-transparent focus:ring-2 transition-all outline-none"
                style={{ '--tw-ring-color': 'color-mix(in srgb, var(--brand-primary) 30%, transparent)' } as any}
                placeholder="••••"
                required
              />
            </div>
            
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={e => setRemember(e.target.checked)}
                  className="w-4 h-4 rounded border-stone-300 dark:border-neutral-600"
                  style={{ accentColor: 'var(--brand-primary)' }}
                />
                Recordarme en este equipo
              </label>
              <button
                type="button"
                onClick={() => toast.info('Contacta al administrador para restablecer tu contraseña. En demo usa la clave 1234.')}
                className="text-xs font-bold transition-colors"
                style={{ color: 'var(--text-link)' }}
              >
                ¿Olvidaste tu contraseña?
              </button>
            </div>

            <button 
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center font-bold py-3.5 px-4 rounded-xl shadow-md transition-all hover:shadow-lg active:scale-[0.98] disabled:opacity-60"
              style={{ background: 'var(--brand-primary)', color: 'var(--text-on-action)' }}
            >
              {loading ? <Spinner className="mr-2" /> : <LogIn className="w-5 h-5 mr-2" />}
              {faceMood === 'success' ? '¡Acceso correcto!' : loading ? 'Verificando...' : 'Ingresar al Sistema'}
            </button>
          </form>
          
          <div className="pinar-login-demo mt-8 pt-6 border-t border-stone-100 dark:border-neutral-700">
            <p className="text-xs text-stone-400 dark:text-stone-500 font-semibold uppercase tracking-wider text-center mb-3">Accesos de prueba</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <DemoRoleButton label="Administrador" onClick={() => autofill('admin@granja.com')} />
              <DemoRoleButton label="Comercial · ventas y reparto" onClick={() => autofill('vendedor@granja.com')} />
              <DemoRoleButton label="Socio" onClick={() => autofill('socio@granja.com')} />
              <DemoRoleButton label="Bodeguero" onClick={() => autofill('bodega@granja.com')} />
              <DemoRoleButton label="Encargado de granja" onClick={() => autofill('despacho@granja.com')} />
            </div>
          </div>
        </div>
        </section>
      </main>
      <footer className="pinar-auth-footer" aria-label="Desarrollado por Keyons">
        <Hexagon aria-hidden="true" size={17} strokeWidth={2.4} />
        <span>Software by <strong>Keyons</strong></span>
      </footer>
    </div>
  );
}

function LoginFace({ mood }: { mood: 'idle' | 'email' | 'password' | 'checking' | 'success' | 'error' }) {
  return (
    <div className={`pinar-login-face is-${mood}`} aria-hidden="true">
      <span className="pinar-login-eye pinar-login-eye--left"><i /></span>
      <span className="pinar-login-eye pinar-login-eye--right"><i /></span>
      <span className="pinar-login-brow pinar-login-brow--left" />
      <span className="pinar-login-brow pinar-login-brow--right" />
      <span className="pinar-login-mouth" />
      <span className="pinar-login-hand pinar-login-hand--left" />
      <span className="pinar-login-hand pinar-login-hand--right" />
    </div>
  );
}

function DemoRoleButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-xs font-semibold py-2.5 px-2 rounded-xl transition-colors border hover:brightness-95"
      style={{
        background: 'var(--bg-muted)',
        color: 'var(--text-secondary)',
        borderColor: 'var(--border-default)',
      }}
    >
      {label}
    </button>
  );
}
