// MODEL — agentes de IA: bitácora (agent_events), memoria (agent_knowledge)
// y las consultas con las que los agentes "perciben" el estado de SIFCE.
const db = require('./db');

// La base no tiene migraciones: si fue creada antes de los agentes, las
// tablas se crean solas al arrancar la API (no toca ningún dato existente).
async function ensureTables() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS agent_events (
      id          BIGSERIAL PRIMARY KEY,
      agent       VARCHAR(40) NOT NULL,
      company_id  UUID REFERENCES companies(id) ON DELETE CASCADE,
      vacancy_id  UUID REFERENCES vacancies(id) ON DELETE CASCADE,
      kind        VARCHAR(20) NOT NULL,
      summary     TEXT NOT NULL,
      data        JSONB,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  await db.query('CREATE INDEX IF NOT EXISTS idx_agent_events_company ON agent_events(company_id, id)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS agent_knowledge (
      agent       VARCHAR(40) NOT NULL,
      company_id  UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      key         VARCHAR(80) NOT NULL,
      value       JSONB NOT NULL,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (agent, company_id, key)
    )`);
}

// --- Bitácora -------------------------------------------------------------------
async function logEvent({ agent, companyId = null, vacancyId = null, kind, summary, data = null }) {
  const { rows } = await db.query(
    `INSERT INTO agent_events (agent, company_id, vacancy_id, kind, summary, data)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [agent, companyId, vacancyId, kind, summary, data ? JSON.stringify(data) : null]
  );
  return rows[0];
}

// companyId null = todas las empresas (superadmin). Los eventos sin empresa
// (de la plataforma) los ve todo el equipo.
async function listEvents({ companyId = null, afterId = 0, limit = 80 }) {
  const { rows } = await db.query(
    `SELECT e.*, v.title AS vacancy_title, c.name AS company_name
     FROM agent_events e
     LEFT JOIN vacancies v ON v.id = e.vacancy_id
     LEFT JOIN companies c ON c.id = e.company_id
     WHERE e.id > $1 AND ($2::uuid IS NULL OR e.company_id = $2 OR e.company_id IS NULL)
     ORDER BY e.id DESC LIMIT $3`,
    [afterId, companyId, limit]
  );
  return rows;
}

// --- Memoria de los agentes -------------------------------------------------------
async function getKnowledge(agent, companyId, key) {
  const { rows } = await db.query(
    'SELECT value, updated_at FROM agent_knowledge WHERE agent = $1 AND company_id = $2 AND key = $3',
    [agent, companyId, key]
  );
  return rows[0] ? rows[0].value : null;
}

async function listKnowledge(agent, companyId, keyPrefix) {
  const { rows } = await db.query(
    `SELECT key, value, updated_at FROM agent_knowledge
     WHERE agent = $1 AND company_id = $2 AND key LIKE $3 ORDER BY key`,
    [agent, companyId, `${keyPrefix}%`]
  );
  return rows;
}

async function setKnowledge(agent, companyId, key, value) {
  await db.query(
    `INSERT INTO agent_knowledge (agent, company_id, key, value) VALUES ($1,$2,$3,$4)
     ON CONFLICT (agent, company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [agent, companyId, key, JSON.stringify(value)]
  );
}

async function deleteKnowledge(agent, companyId, keyPrefix) {
  await db.query('DELETE FROM agent_knowledge WHERE agent = $1 AND company_id = $2 AND key LIKE $3', [
    agent, companyId, `${keyPrefix}%`,
  ]);
}

// Con varias réplicas de la API (Docker Swarm) solo una ejecuta el ciclo de
// un agente a la vez: candado de PostgreSQL (si otra lo tiene, se salta).
async function withLock(name, fn) {
  const client = await db.getClient();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [name]);
    if (!rows[0].ok) return { bloqueado: true };
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [name]);
    }
  } finally {
    client.release();
  }
}

// --- Percepción del Planificador -------------------------------------------------
async function listActiveCompanies() {
  const { rows } = await db.query("SELECT id, name FROM companies WHERE status = 'active' ORDER BY name");
  return rows;
}

async function listActiveVacancies(companyId) {
  const { rows } = await db.query(
    `SELECT id, company_id, title, min_experience_years, required_skills, required_languages, created_at
     FROM vacancies WHERE company_id = $1 AND status = 'active' ORDER BY created_at`,
    [companyId]
  );
  return rows;
}

async function findVacancy(vacancyId) {
  const { rows } = await db.query(
    `SELECT id, company_id, title, min_experience_years, required_skills, required_languages, created_at, status
     FROM vacancies WHERE id = $1`,
    [vacancyId]
  );
  return rows[0] || null;
}

// Postulaciones de la vacante con su análisis, predicción, habilidades del
// candidato y la última vez que cambió de etapa.
async function listApplicationsForBeliefs(vacancyId) {
  const { rows } = await db.query(
    `SELECT a.id, a.status, a.applied_at, u.full_name AS candidate_name, cp.id AS candidate_id,
            ai.status AS ai_status, ai.overall_score, ai.created_at AS ai_created_at,
            (ai.selection_prediction->>'probabilidad')::numeric AS probability,
            COALESCE((SELECT array_agg(lower(s.name)) FROM candidate_skills s WHERE s.candidate_id = cp.id), '{}') AS skills,
            (SELECT max(h.changed_at) FROM application_stage_history h WHERE h.application_id = a.id) AS last_change
     FROM applications a
     JOIN candidate_profiles cp ON cp.id = a.candidate_id
     JOIN users u ON u.id = cp.user_id
     LEFT JOIN ai_analysis_results ai ON ai.application_id = a.id
     WHERE a.vacancy_id = $1`,
    [vacancyId]
  );
  return rows;
}

// Candidatos vinculados a la empresa (con su código) que NO se han postulado
// a esta vacante, con sus habilidades. No sale de la empresa: aislamiento.
async function listLinkedCandidatesNotApplied(companyId, vacancyId) {
  const { rows } = await db.query(
    `SELECT cp.id AS candidate_id, u.full_name AS candidate_name,
            COALESCE((SELECT array_agg(lower(s.name)) FROM candidate_skills s WHERE s.candidate_id = cp.id), '{}') AS skills
     FROM candidate_company_links l
     JOIN candidate_profiles cp ON cp.id = l.candidate_id
     JOIN users u ON u.id = cp.user_id AND u.is_active
     WHERE l.company_id = $1
       AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.vacancy_id = $2 AND a.candidate_id = cp.id)`,
    [companyId, vacancyId]
  );
  return rows;
}

// --- Percepción del Calibrador ----------------------------------------------------
// Decisiones finales (seleccionado / rechazado) tomadas por personas de la
// empresa, con los puntajes del análisis de IA de ese candidato.
async function listDecisionsSince(companyId, since) {
  const { rows } = await db.query(
    `SELECT h.id, h.application_id, h.to_status, h.changed_at, u.full_name AS candidate_name, v.title AS vacancy_title,
            ai.education_score, ai.experience_score, ai.skills_score, ai.languages_score
     FROM application_stage_history h
     JOIN applications a ON a.id = h.application_id
     JOIN vacancies v ON v.id = a.vacancy_id
     JOIN candidate_profiles cp ON cp.id = a.candidate_id
     JOIN users u ON u.id = cp.user_id
     JOIN ai_analysis_results ai ON ai.application_id = a.id AND ai.status = 'completed'
     WHERE v.company_id = $1 AND h.to_status IN ('seleccionado', 'rechazado')
       AND h.changed_at > $2
     ORDER BY h.changed_at, h.id`,
    [companyId, since]
  );
  return rows;
}

module.exports = {
  ensureTables, logEvent, listEvents, getKnowledge, listKnowledge, setKnowledge, deleteKnowledge, withLock,
  listActiveCompanies, listActiveVacancies, findVacancy, listApplicationsForBeliefs, listLinkedCandidatesNotApplied,
  listDecisionsSince,
};
