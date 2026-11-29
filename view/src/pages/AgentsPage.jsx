import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, LineChart, Line,
} from 'recharts';
import { useAuth } from '../context/AuthContext.jsx';
import * as agentesApi from '../api/agentes';
import Loading from '../components/Loading.jsx';
import Alert from '../components/Alert.jsx';
import ConfirmModal from '../components/ConfirmModal.jsx';
import { IconCpu, IconTarget, IconTrendingUp, IconLayers } from '../components/Icons.jsx';
import { CHART_COLORS, axisTick } from '../styles/chartTheme.js';

// ============================================================================
// Agentes de IA: Planificador de vacantes (deliberativo) y Calibrador de
// criterios (adaptativo). Muestra qué perciben, cómo deciden, qué hacen,
// qué aprenden y qué se dicen entre ellos, en vivo.
// ============================================================================

const CRITERIOS = [
  ['formacion', 'Formación'], ['experiencia', 'Experiencia'], ['habilidades', 'Habilidades'], ['idiomas', 'Idiomas'],
];
const COLOR_APRENDIDO = '#6b4c9a';

const CARACTERISTICAS = {
  planificador: [
    ['Autonomía', 'Percibe las vacantes, decide y actúa sin que nadie se lo pida.'],
    ['Inteligencia', 'Razona con creencias, metas e intenciones (BDI) y elige la estrategia de mayor utilidad.'],
    ['Interacción', 'Le pregunta al Calibrador qué valora la empresa y replanifica cuando este le avisa.'],
    ['Proactividad', 'Revisa todas las vacantes cada minuto y reacciona a postulaciones y cambios de etapa.'],
  ],
  calibrador: [
    ['Autonomía', 'Busca solo las decisiones nuevas de los reclutadores y aprende de ellas.'],
    ['Inteligencia', 'Aprendizaje automático en línea (regresión logística, una decisión a la vez).'],
    ['Interacción', 'Responde al Planificador y le avisa cuando las preferencias de la empresa cambian.'],
    ['Proactividad', 'Revisa cada 20 segundos y, cuando ya es confiable, propone nuevos pesos.'],
  ],
};

const TIPO_EVENTO = {
  percepcion: ['Percepción', 'badge-neutral'],
  deliberacion: ['Deliberación', 'badge-en_revision'],
  accion: ['Acción', 'badge-postulado'],
  mensaje: ['Mensaje', 'badge-entrevista'],
  aprendizaje: ['Aprendizaje', 'badge-completed'],
  error: ['Error', 'badge-failed'],
};
const NOMBRE_AGENTE = { planificador: 'Planificador', calibrador: 'Calibrador', plataforma: 'Plataforma' };
const ESTADO_AGENTE = {
  inactivo: 'En pausa', esperando: 'Esperando su próximo ciclo', percibiendo: 'Percibiendo…', decidiendo: 'Decidiendo…', actuando: 'Actuando…',
};

const hora = (f) => new Date(f).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const pct = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)} %`);

function segundosHasta(fecha, ahora) {
  if (!fecha) return null;
  return Math.max(0, Math.round((new Date(fecha).getTime() - ahora) / 1000));
}

// --- Tarjetas de los agentes ----------------------------------------------------------
function AgentCard({ agente, ahora }) {
  const faltan = segundosHasta(agente.proximoCiclo, ahora);
  const activo = ['percibiendo', 'decidiendo', 'actuando'].includes(agente.estado);
  return (
    <div className="card agent-card">
      <div className="agent-card-head">
        <div className={`stat-icon ${agente.tipo === 'deliberativo' ? 'violet' : 'teal'}`}><IconCpu size={22} /></div>
        <div style={{ flex: 1 }}>
          <h3 style={{ margin: 0 }}>{agente.nombre}</h3>
          <span className={`badge ${agente.tipo === 'deliberativo' ? 'badge-en_revision' : 'badge-completed'}`}>Agente {agente.tipo}</span>
        </div>
        <div className="agent-status">
          <span className={`agent-dot ${activo ? 'busy' : agente.estado === 'inactivo' ? 'off' : ''}`} />
          {ESTADO_AGENTE[agente.estado] || agente.estado}
        </div>
      </div>
      <p className="muted" style={{ marginTop: 10 }}>{agente.descripcion}</p>
      <div className="agent-metrics">
        <div><strong>{agente.ciclos}</strong><span>ciclos</span></div>
        <div><strong>{agente.ultimoCiclo ? hora(agente.ultimoCiclo) : '—'}</strong><span>último ciclo</span></div>
        <div><strong>{faltan === null ? '—' : `${faltan} s`}</strong><span>próximo ciclo</span></div>
      </div>
      <ul className="agent-traits">
        {(CARACTERISTICAS[agente.id] || []).map(([t, d]) => <li key={t}><strong>{t}:</strong> {d}</li>)}
      </ul>
      {agente.ultimoError && <Alert type="error">Último error: {agente.ultimoError}</Alert>}
    </div>
  );
}

// --- Planificador ------------------------------------------------------------------------
function PlanCard({ plan }) {
  const c = plan.creencias;
  const max = Math.max(0.05, ...plan.opciones.filter((o) => o.aplicable).map((o) => o.utilidad || 0));
  return (
    <div className="card">
      <div className="section-title-row">
        <h3 style={{ margin: 0 }}>{plan.titulo}</h3>
        <span className="muted" style={{ fontSize: '0.8rem' }}>Deliberó a las {hora(plan.fecha)}</span>
      </div>

      <h4 className="agent-subtitle">1. Creencias (lo que el agente cree que pasa)</h4>
      <div className="chip-row">
        <span className="chip">{c.postulaciones} postulación(es)</span>
        <span className="chip">{c.analisis.completados} analizada(s)</span>
        {(c.analisis.atascados + c.analisis.fallidos) > 0 && <span className="chip chip-warn">{c.analisis.atascados + c.analisis.fallidos} análisis sin resolver</span>}
        <span className="chip">Compatibilidad promedio {pct(c.compatibilidadPromedio)}</span>
        <span className="chip">{c.viables.length} viable(s)</span>
        <span className="chip">{c.diasSinMovimiento} día(s) sin movimiento</span>
        <span className="chip">{c.vinculadosQueEncajan} vinculado(s) que encajan</span>
        {c.seleccionados.length > 0 && <span className="chip chip-ok">Seleccionado: {c.seleccionados.join(', ')}</span>}
      </div>

      <h4 className="agent-subtitle">2. Deseos (metas)</h4>
      {plan.metas.map((m) => (
        <div className="meta-row" key={m.id}>
          <span className={m.cumplida ? 'strength-item' : 'gap-item'} style={{ margin: 0 }}>{m.cumplida ? '✓' : '✕'} {m.descripcion}</span>
          <span className="muted" style={{ fontSize: '0.78rem' }}>importancia {Math.round(m.peso * 100)} % · {m.cumplida ? 'cumplida' : `falta ${Math.round(m.brecha * 100)} %`}</span>
        </div>
      ))}

      <h4 className="agent-subtitle">3. Opciones evaluadas (utilidad esperada)</h4>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th>Estrategia</th><th>Tipo</th><th>Éxito</th><th>Costo</th><th style={{ width: '32%' }}>Utilidad</th></tr></thead>
          <tbody>
            {plan.opciones.map((o) => (
              <tr key={o.id} className={o.id === plan.intencion.id ? 'row-chosen' : ''} style={!o.aplicable ? { opacity: 0.45 } : undefined}>
                <td>{o.id === plan.intencion.id && <strong>➜ </strong>}{o.titulo}</td>
                <td>{o.tipo === 'autonoma' ? 'La hace sola' : o.tipo === 'recomendacion' ? 'Recomienda' : '—'}</td>
                <td>{Math.round(o.exito * 100)} %</td>
                <td>{o.costo}</td>
                <td>
                  {o.aplicable ? (
                    <div className="util-bar"><div style={{ width: `${Math.max(2, ((o.utilidad > 0 ? o.utilidad : 0) / max) * 100)}%` }} /><span>{o.utilidad}</span></div>
                  ) : <span className="muted">no aplica</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h4 className="agent-subtitle">4. Intención y plan</h4>
      <div className="intention-box">
        <div><strong>{plan.intencion.titulo}</strong> {plan.intencion.tipo === 'autonoma' && <span className="badge badge-postulado">acción autónoma</span>}
          {plan.intencion.tipo === 'recomendacion' && <span className="badge badge-entrevista">recomendación · decide el reclutador</span>}</div>
        <ol>{plan.intencion.pasos.map((p) => <li key={p}>{p}</li>)}</ol>
        {plan.resultadoAccion && <p style={{ margin: '6px 0 0' }}><strong>Resultado:</strong> {plan.resultadoAccion}</p>}
      </div>
      <p style={{ marginTop: 12, marginBottom: 0 }}>{plan.explicacion}</p>
      <p className="muted" style={{ fontSize: '0.75rem', margin: '4px 0 0' }}>Redactado con: {plan.fuenteExplicacion}</p>
    </div>
  );
}

function PlanificadorTab({ alCambiar }) {
  const [planes, setPlanes] = useState(null);
  const [error, setError] = useState('');
  const [trabajando, setTrabajando] = useState(false);

  const cargar = useCallback(() => agentesApi.getPlanes().then(setPlanes).catch((e) => setError(e.message)), []);
  useEffect(() => { cargar(); const t = setInterval(cargar, 6000); return () => clearInterval(t); }, [cargar]);

  const deliberar = async () => {
    setTrabajando(true); setError('');
    try { setPlanes(await agentesApi.deliberar()); alCambiar(); } catch (e) { setError(e.message); } finally { setTrabajando(false); }
  };

  return (
    <>
      <div className="section-title-row">
        <p className="muted" style={{ margin: 0, maxWidth: 720 }}>
          Por cada vacante activa el agente arma sus <strong>creencias</strong>, revisa sus <strong>metas</strong>, evalúa varias
          <strong> estrategias</strong> y se compromete con la de mayor utilidad (<strong>intención</strong>). Lo que afecta a personas lo deja como recomendación.
        </p>
        <button type="button" className="btn btn-primary" disabled={trabajando} onClick={deliberar}>{trabajando ? 'Deliberando…' : 'Deliberar ahora'}</button>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {!planes ? <Loading /> : planes.length === 0 ? (
        <div className="card"><p className="muted" style={{ margin: 0 }}>Todavía no hay planes. Presiona <strong>Deliberar ahora</strong> o espera el próximo ciclo del agente.</p></div>
      ) : planes.map((p) => <PlanCard key={p.vacanteId} plan={p} />)}
    </>
  );
}

// --- Calibrador ----------------------------------------------------------------------------
function CalibradorTab({ esAdmin, alCambiar }) {
  const [estado, setEstado] = useState(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [ocultos, setOcultos] = useState({ formacion: 10, experiencia: 25, habilidades: 55, idiomas: 10 });
  const [cantidad, setCantidad] = useState(200);
  const [errorForm, setErrorForm] = useState('');
  const [ultimaSimulacion, setUltimaSimulacion] = useState(null);
  const [trabajando, setTrabajando] = useState('');
  const [confirmar, setConfirmar] = useState(false);

  const cargar = useCallback(() => agentesApi.getCalibrador().then(setEstado).catch((e) => setError(e.message)), []);
  useEffect(() => { cargar(); const t = setInterval(cargar, 5000); return () => clearInterval(t); }, [cargar]);

  const ejecutar = async (clave, fn, mensaje) => {
    setTrabajando(clave); setError(''); setAviso('');
    try { const r = await fn(); if (r) setEstado(r.estado || r); if (mensaje) setAviso(mensaje(r)); alCambiar(); } catch (e) { setError(e.message); } finally { setTrabajando(''); }
  };

  const simular = () => {
    const valores = CRITERIOS.map(([k]) => Number(ocultos[k]));
    const n = Number(cantidad);
    if (valores.some((v) => !Number.isFinite(v) || v < 0 || v > 100) || valores.every((v) => v === 0)) {
      setErrorForm('Cada preferencia debe estar entre 0 y 100, y al menos una debe ser mayor que 0.'); return;
    }
    if (!Number.isInteger(n) || n < 10 || n > 1000) { setErrorForm('La cantidad debe ser un número entero entre 10 y 1000.'); return; }
    setErrorForm('');
    ejecutar('simular', async () => {
      const r = await agentesApi.simular(Object.fromEntries(CRITERIOS.map(([k]) => [k, Number(ocultos[k])])), n);
      setUltimaSimulacion(r);
      return r;
    }, (r) => `El agente aprendió de ${r.cantidad} decisiones simuladas y acertó ${r.aciertosDuranteAprendizaje} mientras aprendía.`);
  };

  if (!estado) return error ? <Alert type="error">{error}</Alert> : <Loading />;

  const comparacion = CRITERIOS.map(([k, n]) => ({
    criterio: n,
    configurado: estado.pesosConfigurados[k],
    aprendido: estado.muestras > 0 ? estado.pesos[k] : null,
    oculto: ultimaSimulacion ? ultimaSimulacion.pesosOcultos[k] : undefined,
  }));

  return (
    <>
      {error && <Alert type="error">{error}</Alert>}
      {aviso && <Alert type="success">{aviso}</Alert>}
      <div className="stat-row" style={{ marginBottom: 22 }}>
        <div className="stat-card"><div className="stat-icon teal"><IconLayers size={20} /></div><div><div className="stat-value">{estado.muestrasReales}</div><div className="stat-label">Decisiones reales aprendidas</div></div></div>
        <div className="stat-card"><div className="stat-icon violet"><IconCpu size={20} /></div><div><div className="stat-value">{estado.muestrasSimuladas}</div><div className="stat-label">Decisiones de práctica</div></div></div>
        <div className="stat-card"><div className="stat-icon blue"><IconTarget size={20} /></div><div><div className="stat-value">{pct(estado.exactitudReciente)}</div><div className="stat-label">Acierto reciente (últimas 50)</div></div></div>
        <div className="stat-card"><div className={`stat-icon ${estado.confiable ? 'teal' : 'amber'}`}><IconTrendingUp size={20} /></div><div><div className="stat-value">{estado.confiable ? 'Confiable' : `${estado.muestras}/${estado.muestrasNecesarias}`}</div><div className="stat-label">{estado.confiable ? 'Ya puede proponer pesos' : 'Decisiones para ser confiable'}</div></div></div>
      </div>

      <div className="grid-2">
        <div className="chart-card">
          <h3>¿Cuánto pesa cada criterio?</h3>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={comparacion}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_COLORS.grid} />
              <XAxis dataKey="criterio" tick={axisTick(11)} />
              <YAxis tick={axisTick(11)} unit="%" width={45} />
              <Tooltip formatter={(v) => `${v} %`} />
              <Legend />
              <Bar dataKey="configurado" name="Configurado por la empresa" fill={CHART_COLORS.primary} radius={[4, 4, 0, 0]} />
              <Bar dataKey="aprendido" name="Aprendido por el agente" fill={COLOR_APRENDIDO} radius={[4, 4, 0, 0]} />
              {ultimaSimulacion && <Bar dataKey="oculto" name="Preferencia oculta (simulación)" fill={CHART_COLORS.accent} radius={[4, 4, 0, 0]} />}
            </BarChart>
          </ResponsiveContainer>
          <p className="muted" style={{ marginBottom: 0 }}>
            <strong>Interpretación:</strong> {estado.muestras === 0
              ? 'El agente todavía no ha visto decisiones: no sabe nada de la empresa.'
              : `Diferencia máxima entre lo configurado y lo aprendido: ${estado.diferenciaMaxima} puntos.`}
          </p>
        </div>
        <div className="chart-card">
          <h3>Curva de aprendizaje</h3>
          {estado.curva.length < 2 ? (
            <p className="muted">Aparece cuando el agente lleve algunas decisiones aprendidas.</p>
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={estado.curva}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_COLORS.grid} />
                <XAxis dataKey="muestras" type="number" domain={[0, 'dataMax']} tick={axisTick(11)} />
                <YAxis domain={[0, 100]} tick={axisTick(11)} unit="%" width={45} />
                <Tooltip formatter={(v) => `${v} %`} labelFormatter={(l) => `${l} decisiones`} />
                <Legend />
                <Line type="monotone" dataKey="exactitud" name="Acierto del agente" stroke={COLOR_APRENDIDO} strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="base" name="Sin aprender (lo más frecuente)" stroke={CHART_COLORS.axis} strokeDasharray="5 5" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
          <p className="muted" style={{ marginBottom: 0 }}>
            <strong>Interpretación:</strong> antes de ver cada decisión el agente la predice; si la línea morada queda por encima de la gris, está aprendiendo de verdad.
          </p>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>Practicar con un reclutador simulado</h3>
          <p className="muted">Define en secreto qué valora un reclutador. El agente no ve estos números: solo ve sus decisiones y debe descubrirlos.</p>
          <div className="grid-2" style={{ gap: 12 }}>
            {CRITERIOS.map(([k, n]) => (
              <label key={k} className="form-group" style={{ margin: 0 }}>
                <span className="form-label">{n} (0-100)</span>
                <input className="form-control" type="number" min="0" max="100" value={ocultos[k]} onChange={(e) => { setErrorForm(''); setOcultos({ ...ocultos, [k]: e.target.value }); }} />
              </label>
            ))}
            <label className="form-group" style={{ margin: 0 }}>
              <span className="form-label">Decisiones a simular</span>
              <input className="form-control" type="number" min="10" max="1000" value={cantidad} onChange={(e) => { setErrorForm(''); setCantidad(e.target.value); }} />
            </label>
          </div>
          {errorForm && <p style={{ color: 'var(--color-danger)', fontSize: '0.82rem', margin: '8px 0 0' }}>{errorForm}</p>}
          <button type="button" className="btn btn-accent" style={{ marginTop: 14 }} disabled={trabajando !== ''} onClick={simular}>
            {trabajando === 'simular' ? 'Aprendiendo…' : 'Simular decisiones y aprender'}
          </button>
        </div>
        <div className="card">
          <h3>Aprender y aplicar</h3>
          <p className="muted">El agente aprende solo de cada decisión real (seleccionado o rechazado) que se registra en SIFCE. También puedes pedírselo ahora.</p>
          <button type="button" className="btn btn-outline" disabled={trabajando !== ''} onClick={() => ejecutar('aprender', agentesApi.aprenderAhora, () => 'El agente revisó las decisiones nuevas.')}>
            {trabajando === 'aprender' ? 'Revisando…' : 'Aprender de las decisiones reales ahora'}
          </button>
          {esAdmin ? (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
              <button type="button" className="btn btn-primary" disabled={trabajando !== '' || !estado.confiable}
                onClick={() => ejecutar('aplicar', agentesApi.aplicarPesos, () => 'Listo: los criterios de evaluación de la empresa ahora usan los pesos aprendidos.')}>
                {trabajando === 'aplicar' ? 'Aplicando…' : 'Aplicar pesos aprendidos'}
              </button>
              <button type="button" className="btn btn-danger" disabled={trabajando !== ''} onClick={() => setConfirmar(true)}>Reiniciar aprendizaje</button>
            </div>
          ) : <p className="muted" style={{ marginTop: 14, marginBottom: 0 }}>Aplicar los pesos aprendidos lo decide el administrador de la empresa.</p>}
          {esAdmin && !estado.confiable && <p className="muted" style={{ fontSize: '0.8rem', marginBottom: 0 }}>Para aplicar pesos el agente necesita al menos {estado.muestrasNecesarias} decisiones.</p>}
        </div>
      </div>
      <ConfirmModal
        open={confirmar}
        title="Reiniciar aprendizaje"
        message="El Calibrador olvidará todo lo aprendido de esta empresa (decisiones reales y de práctica). Los criterios de evaluación configurados no cambian."
        confirmLabel="Reiniciar"
        danger
        onConfirm={() => { setConfirmar(false); setUltimaSimulacion(null); ejecutar('reiniciar', agentesApi.reiniciar, () => 'El Calibrador empezó de cero.'); }}
        onCancel={() => setConfirmar(false)}
      />
    </>
  );
}

// --- Bitácora en vivo ------------------------------------------------------------------------
function Bitacora({ eventos, mostrarEmpresa }) {
  if (eventos.length === 0) return <div className="card"><p className="muted" style={{ margin: 0 }}>Todavía no hay actividad de los agentes.</p></div>;
  return (
    <div className="card agent-log">
      {eventos.map((e) => {
        const [etiqueta, clase] = TIPO_EVENTO[e.kind] || [e.kind, 'badge-neutral'];
        return (
          <div className="agent-log-row" key={e.id}>
            <span className="agent-log-time">{hora(e.created_at)}</span>
            <span className={`badge ${clase}`}>{etiqueta}</span>
            <span className="agent-log-who">{NOMBRE_AGENTE[e.agent] || e.agent}</span>
            <span className="agent-log-text">
              {mostrarEmpresa && e.company_name && <em>{e.company_name} · </em>}
              {e.summary}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function AgentsPage() {
  const { user } = useAuth();
  const esEquipo = user.role === 'company_admin' || user.role === 'recruiter';
  const [estado, setEstado] = useState(null);
  const [eventos, setEventos] = useState([]);
  const [error, setError] = useState('');
  const [pestana, setPestana] = useState(esEquipo ? 'planificador' : 'bitacora');
  const [ahora, setAhora] = useState(Date.now());
  const ultimo = useRef(0);

  const cargarEstado = useCallback(() => agentesApi.getEstado().then(setEstado).catch((e) => setError(e.message)), []);
  const cargarEventos = useCallback(() => agentesApi.getEventos(ultimo.current).then((nuevos) => {
    if (nuevos.length === 0) return;
    ultimo.current = Math.max(ultimo.current, ...nuevos.map((e) => Number(e.id)));
    setEventos((prev) => [...nuevos, ...prev].slice(0, 200));
  }).catch(() => {}), []);
  const refrescar = useCallback(() => { cargarEstado(); cargarEventos(); }, [cargarEstado, cargarEventos]);

  useEffect(() => {
    refrescar();
    const t1 = setInterval(refrescar, 2500);
    const t2 = setInterval(() => setAhora(Date.now()), 1000);
    return () => { clearInterval(t1); clearInterval(t2); };
  }, [refrescar]);

  if (error) return <Alert type="error">{error}</Alert>;
  if (!estado) return <Loading />;

  const pestanas = [
    ...(esEquipo ? [['planificador', 'Planificador (deliberativo)'], ['calibrador', 'Calibrador (adaptativo)']] : []),
    ['bitacora', `Bitácora en vivo (${eventos.length})`],
  ];

  return (
    <div>
      <h2 style={{ marginBottom: 4 }}>Agentes de IA</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Dos agentes trabajan solos dentro de SIFCE y se comunican entre ellos ({estado.mensajesIntercambiados} mensajes intercambiados desde que arrancó la API).
        Ayudan al equipo de selección: la decisión final siempre es humana.
      </p>
      {!estado.iniciada && <Alert type="info">Los relojes de los agentes están en pausa (AGENTES_ACTIVOS=false): puedes ejecutarlos a mano con los botones.</Alert>}
      <div className="grid-2">
        {estado.agentes.map((a) => <AgentCard key={a.id} agente={a} ahora={ahora} />)}
      </div>

      <div className="tabs-row" role="tablist">
        {pestanas.map(([clave, texto]) => (
          <button key={clave} type="button" role="tab" aria-selected={pestana === clave} className={`tab-btn ${pestana === clave ? 'active' : ''}`} onClick={() => setPestana(clave)}>{texto}</button>
        ))}
      </div>
      {pestana === 'planificador' && <PlanificadorTab alCambiar={refrescar} />}
      {pestana === 'calibrador' && <CalibradorTab esAdmin={user.role === 'company_admin'} alCambiar={refrescar} />}
      {pestana === 'bitacora' && <Bitacora eventos={eventos} mostrarEmpresa={user.role === 'superadmin'} />}
    </div>
  );
}
