// ============================================================================
// Redactor del Planificador: convierte su deliberación en una explicación
// corta para el reclutador.
//
// Si SIFCE usa Groq (AI_PROVIDER=groq con AI_API_KEY), un modelo de lenguaje
// redacta la explicación a partir de los datos de la deliberación. Si no hay
// IA disponible o tarda demasiado, se usa una plantilla. La DECISIÓN siempre
// la toma el algoritmo del agente; la IA solo la pone en palabras.
// ============================================================================
const config = require('../config/env');

function plantilla({ creencias, deliberacion }) {
  const { intencion, opciones, metas } = deliberacion;
  const aplicables = opciones.filter((o) => o.aplicable).length;
  const pendientes = metas.filter((m) => !m.cumplida).map((m) => m.descripcion.toLowerCase());
  if (intencion.id === 'mantener') {
    return `Revisé la vacante "${creencias.vacante.titulo}" y todas sus metas están en orden, así que por ahora solo la sigo observando.`;
  }
  return `Para la vacante "${creencias.vacante.titulo}" evalué ${aplicables} estrategia(s) posible(s). `
    + `Elegí "${intencion.titulo}" porque ${intencion.razon}. `
    + (pendientes.length ? `Así avanzo en: ${pendientes.join('; ')}.` : '');
}

async function conGroq(datos) {
  const controlador = new AbortController();
  const limite = setTimeout(() => controlador.abort(), 10000);
  try {
    const respuesta = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      signal: controlador.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.ai.apiKey}` },
      body: JSON.stringify({
        model: config.ai.model || 'openai/gpt-oss-20b',
        temperature: 0.3,
        max_completion_tokens: 700,
        reasoning_effort: 'low',
        messages: [
          {
            role: 'system',
            content: 'Eres el agente Planificador de SIFCE, una plataforma de selección de personal. '
              + 'Explica en español, en 2 o 3 frases claras y sin viñetas, qué decidiste hacer con la vacante y por qué. '
              + 'Habla en primera persona. No inventes datos ni prometas acciones que no estén en el plan: usa solo lo que recibes. '
              + 'Si el plan es una recomendación, aclara que la decisión final es del reclutador.',
          },
          { role: 'user', content: JSON.stringify(datos) },
        ],
      }),
    });
    if (!respuesta.ok) return null;
    const json = await respuesta.json();
    const texto = json.choices?.[0]?.message?.content?.trim();
    return texto && texto.length > 20 ? texto : null;
  } catch (err) {
    return null;
  } finally {
    clearTimeout(limite);
  }
}

async function redactar({ creencias, deliberacion }) {
  const texto = plantilla({ creencias, deliberacion });
  if (config.ai.provider !== 'groq' || !config.ai.apiKey || deliberacion.intencion.id === 'mantener') {
    return { texto, fuente: 'plantilla' };
  }
  const deIa = await conGroq({
    vacante: creencias.vacante.titulo,
    postulaciones: creencias.totalPostulaciones,
    candidatosViables: creencias.viables.map((v) => v.nombre),
    metasPendientes: deliberacion.metas.filter((m) => !m.cumplida).map((m) => m.descripcion),
    opcionesEvaluadas: deliberacion.opciones.filter((o) => o.aplicable).map((o) => ({ opcion: o.titulo, utilidad: o.utilidad })),
    decision: deliberacion.intencion.titulo,
    motivo: deliberacion.intencion.razon,
    plan: deliberacion.intencion.pasos,
  });
  return deIa ? { texto: deIa, fuente: `IA (${config.ai.model || 'openai/gpt-oss-20b'})` } : { texto, fuente: 'plantilla' };
}

module.exports = { redactar, plantilla };
