const router = require('express').Router();
const ctrl = require('../controllers/agentes.controller.js');
const { authenticate } = require('../middleware/auth');
const authorize = require('../middleware/authorize');

// Agentes de IA (docs/AGENTES.md). El superadministrador ve el estado y la
// bitácora de toda la plataforma; cada empresa ve y dirige solo lo suyo.
router.use(authenticate);

router.get('/', authorize('superadmin', 'company_admin', 'recruiter'), ctrl.getEstado);
router.get('/eventos', authorize('superadmin', 'company_admin', 'recruiter'), ctrl.getEventos);

const equipo = authorize('company_admin', 'recruiter');
router.post('/planificador/deliberar', equipo, ctrl.deliberar);
router.get('/planificador/planes', equipo, ctrl.getPlanes);
router.get('/planificador/vacantes/:id', equipo, ctrl.getPlanVacante);

router.get('/calibrador', equipo, ctrl.getCalibrador);
router.post('/calibrador/aprender', equipo, ctrl.aprenderAhora);
router.post('/calibrador/simular', equipo, ctrl.simular);
// Cambiar los pesos de evaluación de la empresa es decisión del administrador.
router.post('/calibrador/aplicar', authorize('company_admin'), ctrl.aplicarPesos);
router.post('/calibrador/reiniciar', authorize('company_admin'), ctrl.reiniciarCalibrador);

module.exports = router;
