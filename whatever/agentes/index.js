// ============================================================================
// Agentes de IA de SIFCE (docs/AGENTES.md).
//
// Crea la plataforma multiagente y registra los dos agentes:
//   - Planificador de vacantes (deliberativo)
//   - Calibrador de criterios (adaptativo)
//
// El resto de SIFCE solo usa notificar(evento, datos) para contarles lo que
// pasa en el entorno, y la API /agentes para verlos y darles órdenes.
// ============================================================================
const config = require('../config/env');
const agentModel = require('../../model/agent.model.js');
const { Plataforma } = require('./plataforma');
const { Planificador } = require('./planificador');
const { Calibrador } = require('./calibrador');

const plataforma = new Plataforma();
const planificador = plataforma.registrar(new Planificador({ intervaloMs: config.agentes.intervaloPlanificadorMs }));
const calibrador = plataforma.registrar(new Calibrador({ intervaloMs: config.agentes.intervaloCalibradorMs }));

// Se llama al arrancar la API: crea las tablas si faltan y enciende los
// relojes de los agentes (salvo en pruebas o con AGENTES_ACTIVOS=false).
async function iniciar() {
  await agentModel.ensureTables();
  if (config.agentes.activos) plataforma.iniciar();
  return plataforma.iniciada;
}

// Eventos del entorno: postulacion_creada, analisis_completado, etapa_cambiada.
function notificar(evento, datos) {
  try {
    plataforma.notificar(evento, datos);
  } catch (err) {
    // un agente nunca debe interrumpir el flujo normal de SIFCE
  }
}

module.exports = { plataforma, planificador, calibrador, iniciar, notificar };
