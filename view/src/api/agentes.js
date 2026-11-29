import client from './client';

// Agentes de IA (Planificador deliberativo y Calibrador adaptativo).
const data = (r) => r.data.data;

export const getEstado = () => client.get('/agentes').then(data);
export const getEventos = (desde = 0) => client.get('/agentes/eventos', { params: { desde } }).then(data);

export const getPlanes = () => client.get('/agentes/planificador/planes').then(data);
export const deliberar = (vacanteId) => client.post('/agentes/planificador/deliberar', vacanteId ? { vacanteId } : {}).then(data);
export const getPlanVacante = (vacanteId) => client.get(`/agentes/planificador/vacantes/${vacanteId}`).then(data);

export const getCalibrador = () => client.get('/agentes/calibrador').then(data);
export const aprenderAhora = () => client.post('/agentes/calibrador/aprender', {}).then(data);
export const simular = (pesosOcultos, cantidad) => client.post('/agentes/calibrador/simular', { pesosOcultos, cantidad }).then(data);
export const aplicarPesos = () => client.post('/agentes/calibrador/aplicar', {}).then(data);
export const reiniciar = () => client.post('/agentes/calibrador/reiniciar', {}).then(data);
