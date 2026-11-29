const agentes = require('../agentes');
const agentModel = require('../../model/agent.model.js');
const vacancyModel = require('../../model/vacancy.model.js');
const view = require('../presenters/response');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { requireCompanyId, assertBelongsToCompany } = require('../utils/scope');
const { logActivity } = require('../services/activityLogService');
const { CRITERIOS } = require('../agentes/aprendizaje');

// ============================================================================
// Agentes de IA: estado de la plataforma, bitácora en vivo y órdenes a los
// agentes. Todo lo de una empresa se filtra por su company_id (aislamiento).
// ============================================================================

const ocupadoOError = (resultado) => {
  if (resultado && (resultado.ocupado || resultado.bloqueado)) {
    throw new AppError('El agente está en medio de un ciclo. Intenta de nuevo en unos segundos.', 409);
  }
};

const getEstado = asyncHandler(async (req, res) => {
  view.ok(res, agentes.plataforma.info());
});

// Bitácora: ?desde=<id> devuelve solo lo nuevo (la página consulta cada 2 s).
const getEventos = asyncHandler(async (req, res) => {
  const companyId = req.user.role === 'superadmin' ? null : requireCompanyId(req);
  const desde = Math.max(0, parseInt(req.query.desde || '0', 10) || 0);
  const limite = Math.min(200, Math.max(1, parseInt(req.query.limite || '80', 10) || 80));
  view.ok(res, await agentModel.listEvents({ companyId, afterId: desde, limit: limite }));
});

// --- Planificador (deliberativo) ---------------------------------------------------
const deliberar = asyncHandler(async (req, res) => {
  const empresaId = requireCompanyId(req);
  const { vacanteId } = req.body || {};
  if (vacanteId) {
    const vacante = await vacancyModel.findById(vacanteId);
    if (!vacante) throw new AppError('Vacante no encontrada.', 404);
    assertBelongsToCompany(vacante.company_id, req);
  }
  ocupadoOError(await agentes.planificador.ciclo({ empresaId, vacanteId, manual: true }));
  view.ok(res, await agentes.planificador.planesDe(empresaId));
});

const getPlanes = asyncHandler(async (req, res) => {
  view.ok(res, await agentes.planificador.planesDe(requireCompanyId(req)));
});

const getPlanVacante = asyncHandler(async (req, res) => {
  const vacante = await vacancyModel.findById(req.params.id);
  if (!vacante) throw new AppError('Vacante no encontrada.', 404);
  assertBelongsToCompany(vacante.company_id, req);
  view.ok(res, await agentModel.getKnowledge('planificador', vacante.company_id, `plan:${vacante.id}`));
});

// --- Calibrador (adaptativo) -------------------------------------------------------
const getCalibrador = asyncHandler(async (req, res) => {
  view.ok(res, await agentes.calibrador.estadoDe(requireCompanyId(req)));
});

const aprenderAhora = asyncHandler(async (req, res) => {
  const empresaId = requireCompanyId(req);
  ocupadoOError(await agentes.calibrador.ciclo({ empresaId, manual: true }));
  view.ok(res, await agentes.calibrador.estadoDe(empresaId));
});

const simular = asyncHandler(async (req, res) => {
  const empresaId = requireCompanyId(req);
  const { pesosOcultos, cantidad } = req.body || {};
  const errores = [];
  const n = Number(cantidad);
  if (!Number.isInteger(n) || n < 10 || n > 1000) errores.push('La cantidad de decisiones debe ser un número entero entre 10 y 1000.');
  if (!pesosOcultos || typeof pesosOcultos !== 'object') {
    errores.push('Indica las preferencias ocultas del reclutador simulado.');
  } else {
    const valores = CRITERIOS.map((c) => Number(pesosOcultos[c]));
    if (valores.some((v) => !Number.isFinite(v) || v < 0 || v > 100)) errores.push('Cada preferencia debe ser un número entre 0 y 100.');
    else if (valores.reduce((a, b) => a + b, 0) <= 0) errores.push('Al menos una preferencia debe ser mayor que 0.');
  }
  if (errores.length) throw new AppError('Revisa los datos de la simulación.', 400, errores);

  const resultado = await agentes.calibrador.simular(empresaId, { pesosOcultos, cantidad: n });
  ocupadoOError(resultado);
  view.ok(res, { ...resultado, estado: await agentes.calibrador.estadoDe(empresaId) });
});

const aplicarPesos = asyncHandler(async (req, res) => {
  const empresaId = requireCompanyId(req);
  const resultado = await agentes.calibrador.aplicarPesos(empresaId);
  if (!resultado.aplicado) throw new AppError(resultado.motivo, 400);
  await logActivity({
    userId: req.user.id, companyId: empresaId, action: 'apply_agent_weights', entityType: 'evaluation_criteria', metadata: resultado.pesos,
  });
  view.ok(res, await agentes.calibrador.estadoDe(empresaId));
});

const reiniciarCalibrador = asyncHandler(async (req, res) => {
  const empresaId = requireCompanyId(req);
  await agentes.calibrador.reiniciar(empresaId);
  view.ok(res, await agentes.calibrador.estadoDe(empresaId));
});

module.exports = {
  getEstado, getEventos, deliberar, getPlanes, getPlanVacante, getCalibrador, aprenderAhora, simular, aplicarPesos, reiniciarCalibrador,
};
