// ============================================================================
// Plataforma multiagente de SIFCE (el "contenedor" de los agentes).
//
// Cumple el papel que en los ejemplos de clase hace aiomas.Container:
//  - Registro: sabe qué agentes existen y en qué estado están.
//  - Mensajería: los agentes se hablan con mensajes tipo FIPA-ACL
//    (performativas "request" = pedir, "inform" = informar).
//  - Eventos del entorno: SIFCE le avisa lo que pasa (postulación nueva,
//    análisis terminado, cambio de etapa) y ella se lo pasa a quien escucha.
//  - Proactividad: cada agente tiene su propio reloj y actúa solo, sin que
//    nadie se lo pida.
//  - Bitácora: todo lo que perciben, deciden, hacen y se dicen queda en
//    agent_events (se ve en vivo en la página "Agentes de IA").
//
// Cada agente sigue el ciclo de la autonomía: percibir -> decidir -> actuar.
// ============================================================================
const agentModel = require('../../model/agent.model.js');
const metrics = require('../services/metrics');

class Agente {
  constructor({ id, nombre, tipo, descripcion, intervaloMs, escucha = [] }) {
    this.id = id;
    this.nombre = nombre;
    this.tipo = tipo;
    this.descripcion = descripcion;
    this.intervaloMs = intervaloMs;
    this.escucha = escucha; // eventos del entorno a los que reacciona
    this.plataforma = null;
    this.estado = 'inactivo';
    this.ciclos = 0;
    this.ultimoCiclo = null;
    this.proximoCiclo = null;
    this.ultimoError = null;
    this.ocupado = false;
    this.reloj = null;
    this.pendientes = new Map(); // empresaId -> temporizador (eventos agrupados)
  }

  // --- Lo que cada agente concreto define ---
  async percibir() { return null; }

  async decidir() { return null; }

  async actuar() { return null; }

  async recibir() { return null; }

  // Un ciclo completo de autonomía. opciones.empresaId limita el ciclo a
  // una empresa; opciones.manual indica que lo pidió una persona.
  async ciclo(opciones = {}) {
    if (this.ocupado) return { ocupado: true };
    this.ocupado = true;
    try {
      const resultado = await agentModel.withLock(`agente:${this.id}`, async () => {
        this.estado = 'percibiendo';
        const percepcion = await this.percibir(opciones);
        this.estado = 'decidiendo';
        const decision = await this.decidir(percepcion, opciones);
        this.estado = 'actuando';
        return this.actuar(decision, opciones);
      });
      this.ciclos += 1;
      this.ultimoCiclo = new Date().toISOString();
      this.ultimoError = null;
      metrics.recordAgentCycle(this.id);
      return resultado;
    } catch (err) {
      this.ultimoError = err.message;
      await this.registrar({ kind: 'error', summary: `El ciclo falló: ${err.message}` });
      throw err;
    } finally {
      this.ocupado = false;
      this.estado = this.reloj ? 'esperando' : 'inactivo';
    }
  }

  // Reacción a un evento del entorno: se agrupan los eventos de la misma
  // empresa que llegan casi juntos y se ejecuta un solo ciclo.
  alPercibirEvento(evento, datos) {
    if (!this.plataforma || !this.plataforma.iniciada) return;
    if (!this.escucha.includes(evento) || !datos || !datos.empresaId) return;
    const clave = datos.empresaId;
    clearTimeout(this.pendientes.get(clave));
    const t = setTimeout(() => {
      this.pendientes.delete(clave);
      this.ciclo({ empresaId: clave, evento, datos }).catch(() => {});
    }, this.esperaEventosMs ?? 1500);
    if (t.unref) t.unref();
    this.pendientes.set(clave, t);
  }

  // Bitácora: lo que el agente percibe / decide / hace / aprende.
  async registrar({ kind, summary, companyId = null, vacancyId = null, data = null }) {
    try {
      return await agentModel.logEvent({ agent: this.id, companyId, vacancyId, kind, summary, data });
    } catch (err) {
      return null; // la bitácora nunca debe tumbar al agente
    }
  }

  // Envía un mensaje a otro agente a través de la plataforma.
  enviar(para, performativa, contenido, empresaId) {
    return this.plataforma.enviar({ de: this.id, para, performativa, contenido, empresaId });
  }

  info() {
    return {
      id: this.id,
      nombre: this.nombre,
      tipo: this.tipo,
      descripcion: this.descripcion,
      estado: this.estado,
      ciclos: this.ciclos,
      ultimoCiclo: this.ultimoCiclo,
      proximoCiclo: this.proximoCiclo,
      intervaloSegundos: Math.round(this.intervaloMs / 1000),
      escucha: this.escucha,
      ultimoError: this.ultimoError,
    };
  }
}

class Plataforma {
  constructor() {
    this.agentes = new Map();
    this.iniciada = false;
    this.mensajes = 0;
  }

  registrar(agente) {
    agente.plataforma = this;
    this.agentes.set(agente.id, agente);
    return agente;
  }

  obtener(id) {
    return this.agentes.get(id);
  }

  // Mensaje entre agentes. Si es "request", la respuesta del receptor vuelve
  // como un "inform" (también queda en la bitácora).
  async enviar({ de, para, performativa, contenido, empresaId = null }) {
    const receptor = this.agentes.get(para);
    if (!receptor) throw new Error(`No existe el agente "${para}".`);
    this.mensajes += 1;
    const emisor = this.agentes.get(de);
    await agentModel.logEvent({
      agent: de, companyId: empresaId, kind: 'mensaje',
      summary: `${emisor ? emisor.nombre : de} → ${receptor.nombre} [${performativa}]: ${contenido.asunto}`,
      data: { de, para, performativa, contenido },
    }).catch(() => {});

    const respuesta = await receptor.recibir({ de, performativa, contenido, empresaId });
    if (performativa === 'request' && respuesta) {
      this.mensajes += 1;
      await agentModel.logEvent({
        agent: para, companyId: empresaId, kind: 'mensaje',
        summary: `${receptor.nombre} → ${emisor ? emisor.nombre : de} [inform]: ${respuesta.asunto}`,
        data: { de: para, para: de, performativa: 'inform', contenido: respuesta },
      }).catch(() => {});
    }
    return respuesta;
  }

  // SIFCE avisa algo que pasó en el entorno; cada agente decide si le importa.
  notificar(evento, datos) {
    if (!this.iniciada) return;
    this.agentes.forEach((agente) => agente.alPercibirEvento(evento, datos));
  }

  // Arranca el reloj de cada agente (proactividad).
  iniciar() {
    if (this.iniciada) return;
    this.iniciada = true;
    this.agentes.forEach((agente) => {
      const programar = () => {
        agente.proximoCiclo = new Date(Date.now() + agente.intervaloMs).toISOString();
      };
      agente.estado = 'esperando';
      programar();
      agente.reloj = setInterval(() => {
        programar();
        agente.ciclo({ proactivo: true }).catch(() => {});
      }, agente.intervaloMs);
      if (agente.reloj.unref) agente.reloj.unref();
    });
    agentModel.logEvent({
      agent: 'plataforma', kind: 'percepcion',
      summary: `Plataforma multiagente iniciada con ${this.agentes.size} agentes: ${[...this.agentes.values()].map((a) => a.nombre).join(' y ')}.`,
    }).catch(() => {});
  }

  detener() {
    this.agentes.forEach((agente) => {
      clearInterval(agente.reloj);
      agente.reloj = null;
      agente.estado = 'inactivo';
      agente.proximoCiclo = null;
    });
    this.iniciada = false;
  }

  info() {
    return {
      iniciada: this.iniciada,
      mensajesIntercambiados: this.mensajes,
      agentes: [...this.agentes.values()].map((a) => a.info()),
    };
  }
}

module.exports = { Agente, Plataforma };
