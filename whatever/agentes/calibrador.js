// ============================================================================
// AGENTE ADAPTATIVO · "Calibrador de criterios"
//
// Aprende de su experiencia y modifica su comportamiento: cada decisión final
// de un reclutador (seleccionado / rechazado) es una lección. Con aprendizaje
// automático en línea (aprendizaje.js) descubre cuánto pesa DE VERDAD cada
// criterio (formación, experiencia, habilidades, idiomas) en las decisiones
// de esa empresa, y mide cómo mejora su acierto con el tiempo.
//
//  - Autonomía: busca solo las decisiones nuevas y aprende de ellas.
//  - Inteligencia: regresión logística entrenada en línea (una decisión a la vez).
//  - Interacción: responde las preguntas del Planificador y le avisa cuando
//    las preferencias de la empresa cambian.
//  - Proactividad: revisa periódicamente si hay decisiones nuevas, y además
//    reacciona en segundos cuando alguien cambia la etapa de un candidato.
//
// Cuando ya es confiable propone nuevos pesos de evaluación; el administrador
// de la empresa decide si los aplica (decisión humana).
// ============================================================================
const { Agente } = require('./plataforma');
const agentModel = require('../../model/agent.model.js');
const criteriaModel = require('../../model/criteria.model.js');
const metrics = require('../services/metrics');
const aprendizaje = require('./aprendizaje');

const ID = 'calibrador';
const CLAVE = 'modelo';
const NOMBRES = { formacion: 'Formación', experiencia: 'Experiencia', habilidades: 'Habilidades', idiomas: 'Idiomas' };
const pesosTexto = (p) => aprendizaje.CRITERIOS.map((c) => `${NOMBRES[c].toLowerCase()} ${Math.round(p[c])} %`).join(', ');

function estadoVacio() {
  return { modelo: aprendizaje.modeloVacio(), ultimaRevision: '1970-01-01T00:00:00Z', procesadas: [], ultimasInformadas: null };
}

class Calibrador extends Agente {
  constructor({ intervaloMs }) {
    super({
      id: ID,
      nombre: 'Calibrador de criterios',
      tipo: 'adaptativo',
      descripcion: 'Aprende de cada decisión de los reclutadores cuánto pesa de verdad cada criterio y mejora su acierto con la experiencia.',
      intervaloMs,
      escucha: ['etapa_cambiada'],
    });
  }

  async cargar(empresaId) {
    return (await agentModel.getKnowledge(ID, empresaId, CLAVE)) || estadoVacio();
  }

  // PERCIBIR: decisiones finales nuevas de cada empresa.
  async percibir({ empresaId } = {}) {
    const empresas = empresaId ? [{ id: empresaId }] : await agentModel.listActiveCompanies();
    const percepciones = [];
    for (const empresa of empresas) {
      /* eslint-disable no-await-in-loop */
      const estado = await this.cargar(empresa.id);
      const vistas = new Set(estado.procesadas);
      const decisiones = (await agentModel.listDecisionsSince(empresa.id, estado.ultimaRevision))
        .filter((d) => !vistas.has(d.id));
      if (decisiones.length > 0) percepciones.push({ empresaId: empresa.id, estado, decisiones });
      /* eslint-enable no-await-in-loop */
    }
    return percepciones;
  }

  // DECIDIR + APRENDER: predice cada decisión antes de verla y corrige sus pesos.
  async decidir(percepciones) {
    return percepciones.map(({ empresaId, estado, decisiones }) => {
      const lecciones = decisiones.map((d) => {
        const puntajes = {
          formacion: d.education_score, experiencia: d.experience_score, habilidades: d.skills_score, idiomas: d.languages_score,
        };
        const seleccionado = d.to_status === 'seleccionado';
        const { probabilidadAntes, acerto } = aprendizaje.aprender(estado.modelo, puntajes, seleccionado, 'real');
        return { d, seleccionado, probabilidadAntes, acerto };
      });
      const ultima = decisiones[decisiones.length - 1];
      estado.ultimaRevision = new Date(ultima.changed_at).toISOString();
      estado.procesadas = [...estado.procesadas, ...decisiones.map((d) => d.id)].slice(-500);
      return { empresaId, estado, lecciones, informar: this.debeInformar(estado) };
    });
  }

  debeInformar(estado) {
    const r = aprendizaje.resumen(estado.modelo);
    if (!r.confiable) return false;
    return !estado.ultimasInformadas || aprendizaje.mayorDiferencia(r.pesos, estado.ultimasInformadas) >= 5;
  }

  // ACTUAR: guarda lo aprendido, lo deja en la bitácora y avisa al Planificador.
  async actuar(decisiones) {
    for (const { empresaId, estado, lecciones, informar } of decisiones) {
      /* eslint-disable no-await-in-loop */
      for (const l of lecciones) {
        await this.registrar({
          kind: 'aprendizaje',
          companyId: empresaId,
          summary: `Aprendí de la decisión sobre ${l.d.candidate_name} (${l.d.vacancy_title}): ${l.seleccionado ? 'seleccionado' : 'rechazado'}. `
            + `Antes de verla le daba ${Math.round(l.probabilidadAntes * 100)} % → ${l.acerto ? 'acerté' : 'me equivoqué y corregí mis pesos'}.`,
          data: { pesos: aprendizaje.pesosAprendidos(estado.modelo), muestras: estado.modelo.muestras },
        });
        metrics.recordAgentAction(ID, 'aprender');
      }
      await this.guardarEInformar(empresaId, estado, informar);
      /* eslint-enable no-await-in-loop */
    }
    return { empresas: decisiones.length };
  }

  async guardarEInformar(empresaId, estado, informar) {
    if (informar) estado.ultimasInformadas = aprendizaje.pesosAprendidos(estado.modelo);
    await agentModel.setKnowledge(ID, empresaId, CLAVE, estado);
    if (informar) {
      await this.enviar('planificador', 'inform', { asunto: 'Las preferencias de la empresa cambiaron', ...this.preferencias(estado) }, empresaId);
    }
  }

  preferencias(estado) {
    const r = aprendizaje.resumen(estado.modelo);
    return {
      tipo: 'preferencias',
      confiable: r.confiable,
      pesos: r.pesos,
      muestras: r.muestras,
      exactitud: r.exactitudReciente,
    };
  }

  // MENSAJES: el Planificador pregunta qué valora de verdad la empresa.
  async recibir({ performativa, contenido, empresaId }) {
    if (performativa !== 'request' || contenido.tipo !== 'preferencias') return null;
    const estado = await this.cargar(empresaId);
    const p = this.preferencias(estado);
    return {
      asunto: p.confiable
        ? `Según ${p.muestras} decisiones, pesan así: ${pesosTexto(p.pesos)} (acierto reciente ${p.exactitud} %).`
        : `Todavía no es confiable: llevo ${p.muestras} decisión(es) y necesito al menos ${aprendizaje.MUESTRAS_CONFIABLE}.`,
      ...p,
    };
  }

  // --- Acciones pedidas desde la página "Agentes de IA" --------------------------

  // Práctica: un reclutador simulado con preferencias ocultas decide sobre
  // candidatos ficticios; el agente debe descubrirlas solo con la experiencia.
  async simular(empresaId, { pesosOcultos, cantidad }) {
    return agentModel.withLock(`agente:${ID}`, async () => {
      const estado = await this.cargar(empresaId);
      const antes = aprendizaje.pesosAprendidos(estado.modelo);
      const { decisiones, pesosOcultos: ocultos } = aprendizaje.simularDecisiones({ pesosOcultos, cantidad });
      let aciertos = 0;
      decisiones.forEach((d) => {
        if (aprendizaje.aprender(estado.modelo, d.puntajes, d.seleccionado, 'simulada').acerto) aciertos += 1;
      });
      const r = aprendizaje.resumen(estado.modelo);
      await this.registrar({
        kind: 'aprendizaje',
        companyId: empresaId,
        summary: `Práctica con ${cantidad} decisiones de un reclutador simulado (prefería en secreto: ${pesosTexto(ocultos)}). `
          + `Ahora creo que pesan: ${pesosTexto(r.pesos)}. Acerté ${aciertos} de ${cantidad} mientras aprendía.`,
        data: { pesosOcultos: ocultos, antes, despues: r.pesos },
      });
      metrics.recordAgentAction(ID, 'simulacion');
      await this.guardarEInformar(empresaId, estado, this.debeInformar(estado));
      return { pesosOcultos: ocultos, pesosAprendidos: r.pesos, aciertosDuranteAprendizaje: aciertos, cantidad, resumen: r };
    });
  }

  async reiniciar(empresaId) {
    await agentModel.deleteKnowledge(ID, empresaId, CLAVE);
    await this.registrar({ kind: 'accion', companyId: empresaId, summary: 'Olvidé todo lo aprendido de esta empresa: empiezo de cero.' });
    await this.enviar('planificador', 'inform', { asunto: 'Reinicié mi aprendizaje', ...this.preferencias(estadoVacio()) }, empresaId);
  }

  // El administrador acepta la propuesta: los pesos de evaluación de la
  // empresa pasan a ser los aprendidos (se reparten dentro de cada categoría).
  async aplicarPesos(empresaId) {
    const estado = await this.cargar(empresaId);
    const r = aprendizaje.resumen(estado.modelo);
    if (!r.confiable) return { aplicado: false, motivo: `Necesito al menos ${aprendizaje.MUESTRAS_CONFIABLE} decisiones (llevo ${r.muestras}).` };

    const criterios = await criteriaModel.listByCompany(empresaId);
    for (const categoria of aprendizaje.CRITERIOS) {
      /* eslint-disable no-await-in-loop */
      const objetivo = r.pesos[categoria];
      const deCategoria = criterios.filter((c) => c.category === categoria);
      if (deCategoria.length === 0) {
        await criteriaModel.create(empresaId, { category: categoria, name: NOMBRES[categoria], weight: objetivo });
        continue;
      }
      const suma = deCategoria.reduce((s, c) => s + Number(c.weight), 0);
      for (const c of deCategoria) {
        const nuevo = suma > 0 ? (Number(c.weight) / suma) * objetivo : objetivo / deCategoria.length;
        await criteriaModel.update(c.id, { weight: Math.round(nuevo * 100) / 100 });
      }
      /* eslint-enable no-await-in-loop */
    }
    await this.registrar({
      kind: 'accion',
      companyId: empresaId,
      summary: `El administrador aplicó mi propuesta: los pesos de evaluación ahora son ${pesosTexto(r.pesos)}.`,
      data: { pesos: r.pesos },
    });
    metrics.recordAgentAction(ID, 'aplicar_pesos');
    await this.enviar('planificador', 'inform', { asunto: 'La empresa adoptó los pesos aprendidos', ...this.preferencias(estado) }, empresaId);
    return { aplicado: true, pesos: r.pesos };
  }

  async estadoDe(empresaId) {
    const { getCategoryWeights } = require('../services/compatibilityService');
    const estado = await this.cargar(empresaId);
    const r = aprendizaje.resumen(estado.modelo);
    const configurados = await getCategoryWeights(empresaId);
    Object.keys(configurados).forEach((k) => { configurados[k] = aprendizaje.redondear(configurados[k]); });
    return {
      ...r,
      pesosConfigurados: configurados,
      diferenciaMaxima: aprendizaje.redondear(aprendizaje.mayorDiferencia(r.pesos, configurados)),
      muestrasNecesarias: aprendizaje.MUESTRAS_CONFIABLE,
    };
  }
}

module.exports = { Calibrador, ID };
