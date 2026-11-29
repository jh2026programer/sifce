// ============================================================================
// Aprendizaje en línea del agente adaptativo (Calibrador).
//
// Es una regresión logística que se entrena DE A UNA decisión a la vez
// (descenso de gradiente estocástico): cada vez que un reclutador marca a un
// candidato como "seleccionado" o "rechazado", el agente:
//   1. predice primero qué habría pasado (para medir si acierta),
//   2. compara con la decisión real,
//   3. corrige sus pesos un poquito en la dirección del error.
// Con el tiempo descubre cuánto pesa de verdad cada criterio (formación,
// experiencia, habilidades, idiomas) en las decisiones de esa empresa.
//
// Funciones puras (sin base de datos): así se prueban solas.
// ============================================================================

const CRITERIOS = ['formacion', 'experiencia', 'habilidades', 'idiomas'];
const VENTANA = 50; // decisiones recientes con las que se mide el acierto
const MUESTRAS_CONFIABLE = 30; // desde aquí sus conclusiones se consideran confiables

const sigmoide = (z) => 1 / (1 + Math.exp(-z));
const redondear = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function modeloVacio() {
  return {
    w: [0, 0, 0, 0],
    b: 0,
    muestras: 0,
    muestrasReales: 0,
    muestrasSimuladas: 0,
    aciertos: 0,
    ventana: [], // 1 = acertó, 0 = falló (últimas VENTANA)
    seleccionadosVentana: [], // 1 = la decisión real fue seleccionar (para la línea base)
    curva: [], // [{ muestras, exactitud, base }]
    actualizado: null,
  };
}

// Puntajes 0-100 -> características centradas en 0 (de -0.5 a 0.5).
function caracteristicas(puntajes) {
  return CRITERIOS.map((c) => (Math.max(0, Math.min(100, Number(puntajes[c]) || 0)) / 100) - 0.5);
}

function probabilidad(modelo, puntajes) {
  const x = caracteristicas(puntajes);
  return sigmoide(modelo.b + modelo.w.reduce((s, wi, i) => s + wi * x[i], 0));
}

const promedio = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

// Aprende de UNA decisión. Devuelve qué predijo antes de aprender y si acertó.
function aprender(modelo, puntajes, seleccionado, fuente = 'real') {
  const x = caracteristicas(puntajes);
  const p = probabilidad(modelo, puntajes);
  const y = seleccionado ? 1 : 0;
  const acerto = (p >= 0.5 ? 1 : 0) === y;

  // Tasa de aprendizaje alta al principio y más prudente con la experiencia.
  const tasa = 2.5 / Math.sqrt(1 + modelo.muestras / 25);
  const l2 = 0.0005;
  const error = y - p;
  modelo.w = modelo.w.map((wi, i) => wi + tasa * (error * x[i] - l2 * wi));
  modelo.b += tasa * error;

  modelo.muestras += 1;
  if (fuente === 'simulada') modelo.muestrasSimuladas += 1;
  else modelo.muestrasReales += 1;
  if (acerto) modelo.aciertos += 1;

  modelo.ventana = [...modelo.ventana, acerto ? 1 : 0].slice(-VENTANA);
  modelo.seleccionadosVentana = [...modelo.seleccionadosVentana, y].slice(-VENTANA);

  // Un punto de la curva de aprendizaje cada 10 decisiones (y en las primeras).
  if (modelo.muestras % 10 === 0 || modelo.muestras <= 3) {
    const tasaSel = promedio(modelo.seleccionadosVentana);
    modelo.curva = [
      ...modelo.curva,
      {
        muestras: modelo.muestras,
        exactitud: redondear(promedio(modelo.ventana) * 100),
        // Línea base: decir siempre lo más frecuente (sin aprender nada).
        base: redondear(Math.max(tasaSel, 1 - tasaSel) * 100),
      },
    ].slice(-120);
  }
  modelo.actualizado = new Date().toISOString();
  return { probabilidadAntes: p, acerto };
}

// Importancia aprendida de cada criterio, en porcentaje (suma 100).
// Un peso negativo significa que ese criterio no ayuda a ser seleccionado: cuenta 0.
function pesosAprendidos(modelo) {
  const positivos = modelo.w.map((w) => Math.max(0, w));
  const total = positivos.reduce((a, b) => a + b, 0);
  const pesos = {};
  CRITERIOS.forEach((c, i) => {
    pesos[c] = total > 0 ? redondear((positivos[i] / total) * 100) : 25;
  });
  return pesos;
}

function resumen(modelo) {
  return {
    muestras: modelo.muestras,
    muestrasReales: modelo.muestrasReales,
    muestrasSimuladas: modelo.muestrasSimuladas,
    exactitudReciente: modelo.ventana.length ? redondear(promedio(modelo.ventana) * 100) : null,
    confiable: modelo.muestras >= MUESTRAS_CONFIABLE,
    pesos: pesosAprendidos(modelo),
    curva: modelo.curva,
    actualizado: modelo.actualizado,
  };
}

// Diferencia más grande (en puntos) entre dos repartos de pesos.
function mayorDiferencia(a, b) {
  return CRITERIOS.reduce((max, c) => Math.max(max, Math.abs((a[c] || 0) - (b[c] || 0))), 0);
}

// --- Simulador de un reclutador -----------------------------------------------
// Para practicar sin esperar meses de decisiones reales: un "reclutador
// simulado" decide con unas preferencias ocultas (que el agente NO conoce) y
// el agente debe descubrirlas solo mirando sus decisiones.
function generadorAleatorio(semilla) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizar(pesos) {
  const total = CRITERIOS.reduce((s, c) => s + Math.max(0, Number(pesos[c]) || 0), 0);
  const out = {};
  CRITERIOS.forEach((c) => {
    out[c] = total > 0 ? (Math.max(0, Number(pesos[c]) || 0) / total) * 100 : 25;
  });
  return out;
}

function simularDecisiones({ pesosOcultos, cantidad = 200, semilla = Date.now() }) {
  const azar = generadorAleatorio(semilla);
  const ocultos = normalizar(pesosOcultos);
  const decisiones = [];
  for (let i = 0; i < cantidad; i += 1) {
    const puntajes = {};
    CRITERIOS.forEach((c) => {
      puntajes[c] = Math.round(25 + 75 * azar() ** 0.8);
    });
    const puntaje = CRITERIOS.reduce((s, c) => s + (ocultos[c] / 100) * puntajes[c], 0);
    // El reclutador no es perfecto: hay algo de azar en cada decisión.
    const seleccionado = azar() < sigmoide((puntaje - 70) / 4);
    decisiones.push({ puntajes, seleccionado });
  }
  return { decisiones, pesosOcultos: Object.fromEntries(CRITERIOS.map((c) => [c, redondear(ocultos[c])])) };
}

module.exports = {
  CRITERIOS, MUESTRAS_CONFIABLE, modeloVacio, probabilidad, aprender, pesosAprendidos, resumen,
  mayorDiferencia, simularDecisiones, normalizar, redondear,
};
