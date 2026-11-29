// ============================================================================
// AGENTE DELIBERATIVO · "Planificador de vacantes"
//
// Usa un modelo interno de cada vacante (creencias) y capacidades de
// planificación: antes de actuar evalúa varias estrategias y elige la de
// mayor utilidad (ver deliberacion.js).
//
//  - Autonomía: percibe la base de datos, decide y actúa solo.
//  - Inteligencia: razonamiento BDI + utilidad esperada; la IA (Groq) redacta
//    la explicación.
//  - Interacción: le pregunta al Calibrador qué valora de verdad la empresa y
//    vuelve a deliberar cuando el Calibrador le avisa que aprendió algo.
//  - Proactividad: revisa todas las vacantes activas cada cierto tiempo, sin
//    que nadie se lo pida, y reacciona a postulaciones y cambios de etapa.
//
// Acciones: reintenta por su cuenta los análisis de IA atascados o fallidos;
// todo lo que afecta a personas (entrevistar, invitar, cambiar requisitos o
// pesos) lo deja como RECOMENDACIÓN: la decisión final es humana.
// ============================================================================
const crypto = require('crypto');
const { Agente } = require('./plataforma');
const agentModel = require('../../model/agent.model.js');
const metrics = require('../services/metrics');
const { formarCreencias, deliberar } = require('./deliberacion');
const { redactar } = require('./redactor');

const ID = 'planificador';

class Planificador extends Agente {
  constructor({ intervaloMs }) {
    super({
      id: ID,
      nombre: 'Planificador de vacantes',
      tipo: 'deliberativo',
      descripcion: 'Arma un modelo de cada vacante, evalúa varias estrategias y elige la de mayor utilidad antes de actuar.',
      intervaloMs,
      escucha: ['postulacion_creada', 'analisis_completado', 'etapa_cambiada', 'preferencias_actualizadas'],
    });
    this.preferencias = new Map(); // empresaId -> lo último que informó el Calibrador
  }

  // Lo que el Calibrador sabe de la empresa: se pregunta una vez y después
  // el Calibrador avisa solo cuando cambia (no se repite la pregunta).
  async preferenciasDe(empresaId) {
    if (!this.preferencias.has(empresaId)) {
      const respuesta = await this.enviar('calibrador', 'request', {
        asunto: '¿Qué criterios pesan de verdad en las decisiones de esta empresa?',
        tipo: 'preferencias',
      }, empresaId);
      this.preferencias.set(empresaId, respuesta || null);
    }
    return this.preferencias.get(empresaId);
  }

  // PERCIBIR: arma las creencias de cada vacante activa.
  async percibir({ empresaId, vacanteId } = {}) {
    const { getCategoryWeights } = require('../services/compatibilityService');
    const empresas = empresaId ? [{ id: empresaId }] : await agentModel.listActiveCompanies();
    const percepciones = [];
    for (const empresa of empresas) {
      /* eslint-disable no-await-in-loop */
      const vacantes = vacanteId
        ? [await agentModel.findVacancy(vacanteId)].filter((v) => v && v.status === 'active' && v.company_id === empresa.id)
        : await agentModel.listActiveVacancies(empresa.id);
      if (vacantes.length === 0) continue;
      const preferencias = await this.preferenciasDe(empresa.id);
      const pesosConfigurados = await getCategoryWeights(empresa.id);
      for (const vacante of vacantes) {
        const anterior = await agentModel.getKnowledge(ID, empresa.id, `plan:${vacante.id}`);
        const creencias = formarCreencias({
          vacante,
          postulaciones: await agentModel.listApplicationsForBeliefs(vacante.id),
          vinculados: await agentModel.listLinkedCandidatesNotApplied(empresa.id, vacante.id),
          preferencias,
          pesosConfigurados,
          reintentos: (anterior && anterior.reintentos) || {},
        });
        percepciones.push({ empresaId: empresa.id, creencias, anterior });
      }
      /* eslint-enable no-await-in-loop */
    }
    return percepciones;
  }

  // DECIDIR: deliberación BDI de cada vacante.
  async decidir(percepciones) {
    return percepciones.map(({ empresaId, creencias, anterior }) => {
      const deliberacion = deliberar(creencias);
      const firma = crypto.createHash('sha1').update(JSON.stringify({
        intencion: deliberacion.intencion.id,
        pasos: deliberacion.intencion.pasos,
        metas: deliberacion.metas.map((m) => m.brecha),
      })).digest('hex');
      return { empresaId, creencias, deliberacion, anterior, firma, cambio: !anterior || anterior.firma !== firma };
    });
  }

  // ACTUAR: guarda el plan, lo explica y ejecuta lo que puede hacer solo.
  async actuar(decisiones, { manual = false } = {}) {
    const planes = [];
    for (const d of decisiones) {
      /* eslint-disable no-await-in-loop */
      const { empresaId, creencias, deliberacion, anterior, firma, cambio } = d;
      const { intencion } = deliberacion;
      const reintentos = { ...((anterior && anterior.reintentos) || {}) };

      if (!cambio && !manual) {
        planes.push(anterior);
        continue; // nada nuevo: no repite la misma recomendación cada ciclo
      }

      const explicacion = cambio ? await redactar({ creencias, deliberacion })
        : { texto: anterior.explicacion, fuente: anterior.fuenteExplicacion };

      let resultadoAccion = null;
      if (intencion.id === 'resolver_analisis') {
        const { runAnalysis } = require('../services/compatibilityService');
        const ids = intencion.datos.postulaciones.slice(0, 5);
        ids.forEach((id) => { reintentos[id] = (reintentos[id] || 0) + 1; });
        const resultados = [];
        for (const applicationId of ids) resultados.push(await runAnalysis({ applicationId }));
        const exitos = resultados.filter((r) => r.success).length;
        resultadoAccion = `Reanalicé ${ids.length} hoja(s) de vida: ${exitos} quedaron listas${exitos < ids.length ? `, ${ids.length - exitos} siguen fallando` : ''}.`;
        metrics.recordAgentAction(ID, 'reanalizar');
      } else if (intencion.tipo === 'recomendacion') {
        metrics.recordAgentAction(ID, intencion.id);
      }

      const plan = {
        vacanteId: creencias.vacante.id,
        titulo: creencias.vacante.titulo,
        fecha: new Date().toISOString(),
        firma,
        creencias: {
          postulaciones: creencias.totalPostulaciones,
          analisis: creencias.analisis,
          compatibilidadPromedio: creencias.compatibilidadPromedio,
          viables: creencias.viables,
          enEspera: creencias.enEspera.length,
          seleccionados: creencias.seleccionados,
          diasAbierta: creencias.vacante.diasAbierta,
          diasSinMovimiento: creencias.diasSinMovimiento,
          cobertura: creencias.cobertura,
          vinculadosQueEncajan: creencias.vinculadosQueEncajan.length,
          preferenciasConfiables: Boolean(creencias.preferencias && creencias.preferencias.confiable),
        },
        metas: deliberacion.metas,
        opciones: deliberacion.opciones.map(({ id, titulo, tipo, aplicable, utilidad, razon, exito, costo }) => ({
          id, titulo, tipo, aplicable, utilidad, razon, exito, costo,
        })),
        intencion: { id: intencion.id, titulo: intencion.titulo, tipo: intencion.tipo, utilidad: intencion.utilidad, razon: intencion.razon, pasos: intencion.pasos },
        resultadoAccion,
        explicacion: explicacion.texto,
        fuenteExplicacion: explicacion.fuente,
        reintentos,
      };
      await agentModel.setKnowledge(ID, empresaId, `plan:${plan.vacanteId}`, plan);

      const aplicables = deliberacion.opciones.filter((o) => o.aplicable);
      await this.registrar({
        kind: 'deliberacion',
        companyId: empresaId,
        vacancyId: plan.vacanteId,
        summary: `"${plan.titulo}": evalué ${aplicables.length} estrategia(s) — `
          + aplicables.slice(0, 3).map((o) => `${o.titulo} (${o.utilidad})`).join(', ')
          + `. Intención: ${intencion.titulo}.`,
        data: { metas: plan.metas, opciones: plan.opciones },
      });
      if (intencion.id !== 'mantener') {
        await this.registrar({
          kind: 'accion',
          companyId: empresaId,
          vacancyId: plan.vacanteId,
          summary: resultadoAccion || `Recomendación para el reclutador: ${intencion.titulo}. ${intencion.pasos[0]}.`,
          data: { intencion: plan.intencion },
        });
      }
      planes.push(plan);
      /* eslint-enable no-await-in-loop */
    }
    return { planes };
  }

  // MENSAJES: el Calibrador avisa que aprendió algo nuevo de la empresa.
  async recibir({ performativa, contenido, empresaId }) {
    if (performativa === 'inform' && contenido.tipo === 'preferencias') {
      this.preferencias.set(empresaId, contenido);
      this.alPercibirEvento('preferencias_actualizadas', { empresaId });
    }
    return null;
  }

  async planesDe(empresaId) {
    const filas = await agentModel.listKnowledge(ID, empresaId, 'plan:');
    const activas = new Set((await agentModel.listActiveVacancies(empresaId)).map((v) => v.id));
    return filas.map((f) => f.value).filter((p) => activas.has(p.vacanteId));
  }
}

module.exports = { Planificador, ID };
