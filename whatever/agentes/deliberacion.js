// ============================================================================
// Deliberación del agente Planificador (modelo BDI: Belief-Desire-Intention).
//
//  - Creencias (beliefs): lo que el agente cree que pasa con cada vacante,
//    armado a partir de lo que percibe en la base de datos.
//  - Deseos (desires): las metas que quiere cumplir para esa vacante, cada
//    una con un peso (importancia).
//  - Opciones: estrategias posibles. De cada una estima cuánto ayudaría a
//    cada meta, qué tan probable es que funcione y cuánto cuesta.
//  - Intención (intention): la opción de mayor utilidad esperada, con un plan
//    de pasos concretos.
//
//      utilidad = Σ (peso de la meta × lo que falta para cumplirla × aporte)
//                 × probabilidad de éxito − costo
//
// Funciones puras (sin base de datos): así se prueban solas.
// ============================================================================

const META_VIABLES = 3; // candidatos viables que se quieren por vacante
const COMPAT_VIABLE = 75; // compatibilidad desde la que alguien es viable
const PROB_VIABLE = 50; // ...o probabilidad de selección (minería de datos)
const MINUTOS_ANALISIS_ATASCADO = 2;
const MAX_REINTENTOS = 2;

const METAS = [
  { id: 'pool', descripcion: `Tener al menos ${META_VIABLES} candidatos viables`, peso: 0.35 },
  { id: 'analisis', descripcion: 'Que todas las hojas de vida queden analizadas', peso: 0.25 },
  { id: 'avance', descripcion: 'Mantener el proceso en movimiento', peso: 0.25 },
  { id: 'criterios', descripcion: 'Evaluar con lo que de verdad valora la empresa', peso: 0.15 },
];

const ETAPAS_EN_ESPERA = ['postulado', 'en_revision', 'preseleccionado'];
const NOMBRES_CRITERIOS = { formacion: 'formación', experiencia: 'experiencia', habilidades: 'habilidades', idiomas: 'idiomas' };

const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const tieneHabilidad = (habilidades, requerida) => {
  const r = sinTildes(requerida);
  return habilidades.some((h) => {
    const s = sinTildes(h);
    return s === r || (r.length > 2 && (s.includes(r) || r.includes(s)) && s.length > 2);
  });
};
const dias = (desde, ahora) => Math.max(0, Math.floor((ahora - new Date(desde).getTime()) / 86400000));
const num = (v) => (v === null || v === undefined ? null : Number(v));
const pct = (v) => `${Math.round(v)} %`;

function formarCreencias({ vacante, postulaciones, vinculados = [], preferencias = null, pesosConfigurados = null, reintentos = {}, ahora = Date.now() }) {
  const requeridas = (vacante.required_skills || []).map((s) => (typeof s === 'string' ? s : s.name)).filter(Boolean);
  const activas = postulaciones.filter((p) => p.status !== 'retirado');

  const atascadas = activas.filter((p) => ['pending', 'processing'].includes(p.ai_status)
    && (ahora - new Date(p.ai_created_at || p.applied_at).getTime()) > MINUTOS_ANALISIS_ATASCADO * 60000);
  const fallidas = activas.filter((p) => p.ai_status === 'failed');
  const porResolver = [...atascadas, ...fallidas].filter((p) => (reintentos[p.id] || 0) < MAX_REINTENTOS);

  const candidatos = activas.map((p) => ({
    postulacionId: p.id,
    nombre: p.candidate_name,
    estado: p.status,
    compatibilidad: num(p.overall_score),
    probabilidad: num(p.probability),
    habilidades: p.skills || [],
  }));
  const esViable = (c) => c.estado !== 'rechazado'
    && ((c.compatibilidad !== null && c.compatibilidad >= COMPAT_VIABLE) || (c.probabilidad !== null && c.probabilidad >= PROB_VIABLE));
  const viables = candidatos.filter(esViable)
    .sort((a, b) => (b.probabilidad ?? 0) - (a.probabilidad ?? 0) || (b.compatibilidad ?? 0) - (a.compatibilidad ?? 0));
  const enEspera = viables.filter((c) => ETAPAS_EN_ESPERA.includes(c.estado));
  const seleccionados = candidatos.filter((c) => c.estado === 'seleccionado');

  const ultimosMovimientos = activas.map((p) => new Date(p.last_change || p.applied_at).getTime());
  const ultimoMovimiento = ultimosMovimientos.length ? Math.max(...ultimosMovimientos) : new Date(vacante.created_at).getTime();

  const cobertura = requeridas.map((h) => ({
    habilidad: h,
    tienen: candidatos.filter((c) => tieneHabilidad(c.habilidades, h)).length,
    total: candidatos.length,
  }));

  const vinculadosQueEncajan = vinculados.map((v) => {
    const cumple = requeridas.filter((h) => tieneHabilidad(v.skills || [], h));
    return { nombre: v.candidate_name, cumple: cumple.length, requeridas: requeridas.length, coincidencia: requeridas.length ? (cumple.length / requeridas.length) * 100 : 0 };
  }).filter((v) => v.coincidencia >= 50).sort((a, b) => b.coincidencia - a.coincidencia);

  return {
    vacante: { id: vacante.id, titulo: vacante.title, empresaId: vacante.company_id, diasAbierta: dias(vacante.created_at, ahora), requeridas },
    totalPostulaciones: activas.length,
    analisis: {
      completados: activas.filter((p) => p.ai_status === 'completed').length,
      enCurso: activas.filter((p) => ['pending', 'processing'].includes(p.ai_status)).length - atascadas.length,
      atascados: atascadas.length,
      fallidos: fallidas.length,
      porResolver: porResolver.map((p) => ({ postulacionId: p.id, nombre: p.candidate_name, estado: p.ai_status })),
    },
    compatibilidadPromedio: candidatos.filter((c) => c.compatibilidad !== null).length
      ? Math.round(candidatos.filter((c) => c.compatibilidad !== null).reduce((s, c) => s + c.compatibilidad, 0) / candidatos.filter((c) => c.compatibilidad !== null).length)
      : null,
    viables: viables.map(({ habilidades, ...c }) => c),
    enEspera: enEspera.map(({ habilidades, ...c }) => c),
    seleccionados: seleccionados.map((c) => c.nombre),
    diasSinMovimiento: dias(ultimoMovimiento, ahora),
    cobertura,
    vinculadosQueEncajan,
    preferencias,
    pesosConfigurados,
  };
}

// --- Deseos: cuánto falta para cumplir cada meta (0 = cumplida, 1 = nada) ---
function evaluarMetas(c) {
  const hayElegido = c.seleccionados.length > 0;
  const difCriterios = diferenciaCriterios(c);
  const brecha = {
    pool: hayElegido ? 0 : Math.max(0, (META_VIABLES - c.viables.length) / META_VIABLES),
    analisis: c.analisis.porResolver.length > 0 ? 1 : 0,
    avance: hayElegido ? 1 : (c.enEspera.length > 0 ? Math.min(1, 0.5 + c.diasSinMovimiento / 14) : 0),
    criterios: difCriterios >= 10 ? Math.min(1, difCriterios / 30) : 0,
  };
  return METAS.map((m) => ({ ...m, brecha: Math.round(brecha[m.id] * 100) / 100, cumplida: brecha[m.id] === 0 }));
}

function diferenciaCriterios(c) {
  if (!c.preferencias || !c.preferencias.confiable || !c.pesosConfigurados) return 0;
  return Object.keys(NOMBRES_CRITERIOS).reduce(
    (max, k) => Math.max(max, Math.abs((c.preferencias.pesos[k] || 0) - (c.pesosConfigurados[k] || 0))), 0
  );
}

// --- Opciones (estrategias) que el agente considera -------------------------------
function generarOpciones(c) {
  const hayElegido = c.seleccionados.length > 0;
  const faltan = Math.max(0, META_VIABLES - c.viables.length);
  const opciones = [];

  opciones.push({
    id: 'resolver_analisis',
    titulo: 'Reintentar los análisis atascados o fallidos',
    tipo: 'autonoma',
    aplicable: c.analisis.porResolver.length > 0,
    aporte: { analisis: 1 },
    exito: 0.85,
    costo: 0.02,
    razon: `${c.analisis.porResolver.length} hoja(s) de vida no tienen análisis y sin él no se pueden comparar`,
    pasos: [
      ...c.analisis.porResolver.map((p) => `Reanalizar la hoja de vida de ${p.nombre} (estaba "${p.estado}")`),
      'Comprobar el resultado en el próximo ciclo',
    ],
    datos: { postulaciones: c.analisis.porResolver.map((p) => p.postulacionId) },
  });

  const top = c.enEspera.slice(0, 3);
  opciones.push({
    id: 'priorizar_entrevistas',
    titulo: 'Priorizar entrevistas con los mejores candidatos',
    tipo: 'recomendacion',
    aplicable: !hayElegido && top.length > 0,
    aporte: { avance: 1, pool: 0.2 },
    exito: 0.8,
    costo: 0.1,
    razon: `hay ${c.enEspera.length} candidato(s) viable(s) esperando y el proceso lleva ${c.diasSinMovimiento} día(s) sin moverse`,
    pasos: [
      ...top.map((t) => `Citar a entrevista a ${t.nombre} (compatibilidad ${t.compatibilidad !== null ? pct(t.compatibilidad) : '—'}`
        + `${t.probabilidad !== null ? `, probabilidad de selección ${pct(t.probabilidad)}` : ''})`),
      'Registrar la decisión final en SIFCE para que el Calibrador aprenda de ella',
    ],
  });

  const invitables = c.vinculadosQueEncajan.slice(0, 3);
  opciones.push({
    id: 'invitar_vinculados',
    titulo: 'Invitar a candidatos vinculados que encajan',
    tipo: 'recomendacion',
    aplicable: !hayElegido && faltan > 0 && invitables.length > 0,
    aporte: { pool: Math.min(1, invitables.length / Math.max(1, faltan)) },
    exito: 0.5,
    costo: 0.08,
    razon: `faltan ${faltan} candidato(s) viable(s) y ${c.vinculadosQueEncajan.length} persona(s) ya vinculada(s) a la empresa cumplen buena parte de los requisitos`,
    pasos: [
      ...invitables.map((v) => `Invitar a ${v.nombre} a postularse (cumple ${v.cumple} de ${v.requeridas} habilidades)`),
      'Revisar si se postulan en los próximos días',
    ],
  });

  const escasa = c.cobertura.filter((h) => h.total >= 2 && h.tienen / h.total < 0.4).sort((a, b) => a.tienen / a.total - b.tienen / b.total)[0];
  opciones.push({
    id: 'flexibilizar_requisito',
    titulo: escasa ? `Volver deseable (no obligatoria) la habilidad "${escasa.habilidad}"` : 'Flexibilizar un requisito escaso',
    tipo: 'recomendacion',
    aplicable: !hayElegido && faltan > 0 && Boolean(escasa),
    aporte: { pool: 0.6 },
    exito: 0.45,
    costo: 0.25,
    razon: escasa ? `solo ${escasa.tienen} de ${escasa.total} postulantes tienen "${escasa.habilidad}" y eso deja la vacante con pocos viables` : '',
    pasos: escasa ? [
      `Pasar "${escasa.habilidad}" de obligatoria a deseable en la vacante`,
      'Volver a analizar las postulaciones con los requisitos ajustados',
      'Ofrecer capacitación en esa habilidad al candidato elegido',
    ] : [],
  });

  opciones.push({
    id: 'ampliar_convocatoria',
    titulo: 'Ampliar la convocatoria',
    tipo: 'recomendacion',
    aplicable: !hayElegido && c.totalPostulaciones === 0,
    aporte: { pool: 0.5 },
    exito: 0.4,
    costo: 0.05,
    razon: `la vacante lleva ${c.vacante.diasAbierta} día(s) abierta sin postulaciones`,
    pasos: [
      'Compartir el código de acceso de la empresa con nuevos candidatos',
      'Difundir la vacante en los canales internos de la empresa',
    ],
  });

  const dif = diferenciaCriterios(c);
  opciones.push({
    id: 'ajustar_criterios',
    titulo: 'Ajustar los pesos de evaluación a lo aprendido',
    tipo: 'recomendacion',
    aplicable: dif >= 10,
    aporte: { criterios: 1 },
    exito: 0.75,
    costo: 0.05,
    razon: c.preferencias && c.preferencias.confiable
      ? `el Calibrador aprendió de ${c.preferencias.muestras} decisiones que los pesos reales difieren hasta ${Math.round(dif)} puntos de los configurados`
      : '',
    pasos: c.preferencias && c.preferencias.confiable ? [
      `Usar: ${Object.entries(NOMBRES_CRITERIOS).map(([k, n]) => `${n} ${pct(c.preferencias.pesos[k])}`).join(', ')}`,
      'El administrador lo aplica con un clic en la página "Agentes de IA"',
    ] : [],
  });

  opciones.push({
    id: 'cerrar_vacante',
    titulo: 'Cerrar la vacante',
    tipo: 'recomendacion',
    aplicable: hayElegido,
    aporte: { avance: 1 },
    exito: 0.9,
    costo: 0.05,
    razon: `ya hay candidato(s) seleccionado(s): ${c.seleccionados.join(', ')}`,
    pasos: ['Cerrar la vacante para que no reciba más postulaciones', 'Informar a los demás postulantes'],
  });

  opciones.push({
    id: 'mantener',
    titulo: 'Seguir observando',
    tipo: 'ninguna',
    aplicable: true,
    aporte: {},
    exito: 1,
    costo: 0,
    razon: 'todas las metas están cumplidas o no hay nada útil que hacer por ahora',
    pasos: ['Seguir observando la vacante en los próximos ciclos'],
  });

  return opciones;
}

function utilidad(opcion, metas) {
  const beneficio = metas.reduce((s, m) => s + m.peso * m.brecha * (opcion.aporte[m.id] || 0), 0);
  return Math.round((beneficio * opcion.exito - opcion.costo) * 1000) / 1000;
}

function deliberar(creencias) {
  const metas = evaluarMetas(creencias);
  const opciones = generarOpciones(creencias)
    .map((o) => ({ ...o, utilidad: o.aplicable ? utilidad(o, metas) : null }))
    .sort((a, b) => (b.utilidad ?? -Infinity) - (a.utilidad ?? -Infinity));
  const mejor = opciones.find((o) => o.aplicable && o.utilidad > 0) || opciones.find((o) => o.id === 'mantener');
  return { metas, opciones, intencion: mejor };
}

module.exports = {
  METAS, META_VIABLES, MAX_REINTENTOS, NOMBRES_CRITERIOS, formarCreencias, evaluarMetas, generarOpciones, utilidad, deliberar, tieneHabilidad,
};
