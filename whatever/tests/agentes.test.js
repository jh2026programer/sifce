// Agentes de IA: Planificador (deliberativo) y Calibrador (adaptativo).
const { resetDatabase } = require('./helpers/db');
const { api, loginAll, companyIds } = require('./helpers/api');
const aprendizaje = require('../agentes/aprendizaje');
const { deliberar, formarCreencias } = require('../agentes/deliberacion');
const agentes = require('../agentes');
const db = require('../../model/db');

let t;
let ids;

afterAll(() => db.pool.end());

beforeAll(async () => {
  await resetDatabase();
  await agentes.iniciar(); // crea las tablas; en pruebas no enciende los relojes
  t = await loginAll(['superadmin', 'adminTechnova', 'recruiter', 'adminAndino']);
  ids = await companyIds(t.superadmin);
}, 60000);

describe('Aprendizaje en línea (Calibrador)', () => {
  test('descubre las preferencias ocultas de un reclutador simulado', () => {
    const modelo = aprendizaje.modeloVacio();
    const ocultos = { formacion: 10, experiencia: 30, habilidades: 50, idiomas: 10 };
    const { decisiones } = aprendizaje.simularDecisiones({ pesosOcultos: ocultos, cantidad: 400, semilla: 42 });
    decisiones.forEach((d) => aprendizaje.aprender(modelo, d.puntajes, d.seleccionado, 'simulada'));
    const r = aprendizaje.resumen(modelo);
    expect(r.confiable).toBe(true);
    // Con decisiones humanas (que tienen algo de azar) no es exacto, pero se acerca.
    expect(aprendizaje.mayorDiferencia(r.pesos, ocultos)).toBeLessThan(15);
    // Habilidades debe quedar como el criterio más importante.
    expect(Math.max(...Object.values(r.pesos))).toBe(r.pesos.habilidades);
    // Aprende: acierta más que decir siempre lo más frecuente.
    const ultimo = r.curva[r.curva.length - 1];
    expect(ultimo.exactitud).toBeGreaterThan(ultimo.base);
  });
});

describe('Deliberación BDI (Planificador)', () => {
  const vacante = { id: 'v1', company_id: 'c1', title: 'Backend', required_skills: [{ name: 'Node.js' }, { name: 'Docker' }], created_at: new Date(Date.now() - 10 * 86400000) };
  const hace = (d) => new Date(Date.now() - d * 86400000);

  test('con candidatos viables esperando, prioriza entrevistas', () => {
    const c = formarCreencias({
      vacante,
      postulaciones: [
        { id: 'a1', status: 'postulado', candidate_name: 'Ana', ai_status: 'completed', overall_score: 92, probability: 70, skills: ['node.js'], applied_at: hace(9), last_change: hace(9) },
        { id: 'a2', status: 'postulado', candidate_name: 'Beto', ai_status: 'completed', overall_score: 40, probability: 3, skills: [], applied_at: hace(9), last_change: hace(9) },
      ],
    });
    const d = deliberar(c);
    expect(d.intencion.id).toBe('priorizar_entrevistas');
    expect(d.intencion.pasos[0]).toContain('Ana');
    // Evaluó varias opciones antes de decidir.
    expect(d.opciones.filter((o) => o.aplicable).length).toBeGreaterThan(1);
  });

  test('si hay análisis fallidos, la acción autónoma es reintentarlos', () => {
    const c = formarCreencias({
      vacante,
      postulaciones: [{ id: 'a1', status: 'postulado', candidate_name: 'Ana', ai_status: 'failed', applied_at: hace(1) }],
    });
    const d = deliberar(c);
    expect(d.intencion.id).toBe('resolver_analisis');
    expect(d.intencion.tipo).toBe('autonoma');
  });

  test('sin postulaciones, propone ampliar la convocatoria', () => {
    const d = deliberar(formarCreencias({ vacante, postulaciones: [] }));
    expect(d.intencion.id).toBe('ampliar_convocatoria');
  });

  test('no reintenta indefinidamente un análisis que sigue fallando', () => {
    const c = formarCreencias({
      vacante,
      postulaciones: [{ id: 'a1', status: 'postulado', candidate_name: 'Ana', ai_status: 'failed', applied_at: hace(1) }],
      reintentos: { a1: 2 },
    });
    expect(deliberar(c).intencion.id).not.toBe('resolver_analisis');
  });
});

describe('API /agentes', () => {
  test('el candidato no tiene acceso a los agentes', async () => {
    const { login } = require('./helpers/api');
    const tokenMaria = await login('maria.gomez@correo.demo');
    const res = await api(tokenMaria).get('/agentes');
    expect(res.status).toBe(403);
  });

  test('estado de la plataforma con los dos agentes', async () => {
    const res = await api(t.recruiter).get('/agentes');
    expect(res.status).toBe(200);
    const tipos = res.body.data.agentes.map((a) => a.tipo).sort();
    expect(tipos).toEqual(['adaptativo', 'deliberativo']);
  });

  test('el Planificador delibera sobre las vacantes de la empresa y pregunta al Calibrador', async () => {
    const res = await api(t.recruiter).post('/agentes/planificador/deliberar', {});
    expect(res.status).toBe(200);
    const planes = res.body.data;
    expect(planes.length).toBe(2); // TechNova tiene 2 vacantes activas
    planes.forEach((p) => {
      expect(p.metas).toHaveLength(4);
      expect(p.opciones.length).toBeGreaterThan(3);
      expect(p.intencion.pasos.length).toBeGreaterThan(0);
      expect(p.explicacion).toBeTruthy();
    });

    const eventos = (await api(t.recruiter).get('/agentes/eventos')).body.data;
    expect(eventos.some((e) => e.kind === 'deliberacion')).toBe(true);
    // Interacción: hubo mensajes entre los dos agentes.
    expect(eventos.some((e) => e.kind === 'mensaje' && e.data.de === 'planificador' && e.data.para === 'calibrador')).toBe(true);
    expect(eventos.some((e) => e.kind === 'mensaje' && e.data.de === 'calibrador')).toBe(true);
  });

  test('aislamiento: otra empresa no ve el plan ni la bitácora de TechNova', async () => {
    const planes = (await api(t.recruiter).get('/agentes/planificador/planes')).body.data;
    const res = await api(t.adminAndino).get(`/agentes/planificador/vacantes/${planes[0].vacanteId}`);
    expect(res.status).toBe(404);
    const eventosAndino = (await api(t.adminAndino).get('/agentes/eventos')).body.data;
    expect(eventosAndino.every((e) => e.company_id === null || e.company_id === ids.andino)).toBe(true);
  });

  test('el Calibrador aprende de una simulación y avisa al Planificador', async () => {
    const res = await api(t.recruiter).post('/agentes/calibrador/simular', {
      pesosOcultos: { formacion: 10, experiencia: 20, habilidades: 60, idiomas: 10 }, cantidad: 300,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.estado.confiable).toBe(true);
    expect(res.body.data.estado.muestrasSimuladas).toBe(300);
    expect(res.body.data.pesosAprendidos.habilidades).toBeGreaterThan(40);
    const eventos = (await api(t.recruiter).get('/agentes/eventos')).body.data;
    expect(eventos.some((e) => e.kind === 'mensaje' && e.data.de === 'calibrador' && e.data.performativa === 'inform')).toBe(true);
  });

  test('valida los datos de la simulación', async () => {
    const res = await api(t.recruiter).post('/agentes/calibrador/simular', { pesosOcultos: { formacion: -5 }, cantidad: 5 });
    expect(res.status).toBe(400);
  });

  test('aprende de una decisión real de un reclutador', async () => {
    const vacantes = (await api(t.recruiter).get('/vacancies')).body.data;
    let postulacion = null;
    for (const v of vacantes) {
      // eslint-disable-next-line no-await-in-loop
      const ranking = (await api(t.recruiter).get(`/applications/vacancy/${v.id}/ranking`)).body.data || [];
      if (ranking.length) { postulacion = ranking[0]; break; }
    }
    expect(postulacion).toBeTruthy();
    const antes = (await api(t.recruiter).get('/agentes/calibrador')).body.data.muestrasReales;
    expect((await api(t.recruiter).patch(`/applications/${postulacion.application_id}/stage`, { status: 'seleccionado' })).status).toBe(200);
    const despues = (await api(t.recruiter).post('/agentes/calibrador/aprender', {})).body.data;
    expect(despues.muestrasReales).toBe(antes + 1);
    const eventos = (await api(t.recruiter).get('/agentes/eventos')).body.data;
    expect(eventos.some((e) => e.kind === 'aprendizaje' && e.summary.includes(postulacion.candidate_name))).toBe(true);
  });

  test('solo el administrador aplica los pesos aprendidos', async () => {
    expect((await api(t.recruiter).post('/agentes/calibrador/aplicar', {})).status).toBe(403);
    const res = await api(t.adminTechnova).post('/agentes/calibrador/aplicar', {});
    expect(res.status).toBe(200);
    expect(res.body.data.diferenciaMaxima).toBeLessThan(1);
    const criterios = (await api(t.adminTechnova).get('/criteria')).body.data;
    const suma = criterios.reduce((s, c) => s + Number(c.weight), 0);
    expect(Math.round(suma)).toBe(100);
  });

  test('reiniciar borra lo aprendido', async () => {
    const res = await api(t.adminTechnova).post('/agentes/calibrador/reiniciar', {});
    expect(res.status).toBe(200);
    expect(res.body.data.muestras).toBe(0);
  });
});
