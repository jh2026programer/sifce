# Agentes de IA en SIFCE

SIFCE tiene una **plataforma multiagente** con dos agentes de software que trabajan solos dentro del
sistema y se comunican entre ellos:

| Agente | Tipo | Qué hace |
|---|---|---|
| **Planificador de vacantes** | Deliberativo | Arma un modelo interno de cada vacante, evalúa varias estrategias y elige la de mayor utilidad antes de actuar. |
| **Calibrador de criterios** | Adaptativo | Aprende de cada decisión de los reclutadores cuánto pesa de verdad cada criterio y mejora su acierto con la experiencia. |

Los dos **ayudan** al equipo de selección: lo que afecta a personas (entrevistar, invitar, cambiar
requisitos o pesos) lo dejan como recomendación. La decisión final siempre es humana.

## Características de los agentes (las de la clase)

| Característica | Planificador (deliberativo) | Calibrador (adaptativo) |
|---|---|---|
| **Autonomía: percepción** | Lee de la base de datos las vacantes activas, postulaciones, análisis de IA, predicciones y candidatos vinculados. | Lee las decisiones finales nuevas (seleccionado / rechazado) con los puntajes de la IA. |
| **Autonomía: decisión** | Razonamiento BDI con utilidad esperada (ver abajo). | Regresión logística entrenada en línea: predice cada decisión antes de verla y corrige sus pesos. |
| **Autonomía: acción** | Reintenta solo los análisis atascados o fallidos; publica recomendaciones con su plan. | Guarda lo aprendido, propone nuevos pesos y avisa al Planificador. |
| **Inteligencia** | Planificación BDI + redacción con IA (Groq). | Aprendizaje automático. |
| **Interacción** | Le pregunta al Calibrador qué valora la empresa (`request`). | Le responde (`inform`) y le avisa solo cuando las preferencias cambian. |
| **Proactividad** | Revisa todas las vacantes cada 60 s y reacciona en segundos a postulaciones y cambios de etapa. | Revisa cada 20 s y reacciona en segundos cuando alguien cambia una etapa. |

## Cómo piensa el Planificador (BDI)

Para cada vacante activa (`whatever/agentes/deliberacion.js`):

1. **Creencias:** postulaciones, análisis completos / atascados / fallidos, compatibilidad promedio,
   candidatos viables (compatibilidad ≥ 75 % o probabilidad de selección ≥ 50 %), días sin movimiento,
   qué tantos postulantes tienen cada habilidad requerida, candidatos vinculados a la empresa que encajan
   y lo que le contó el Calibrador.
2. **Deseos (metas)**, cada uno con su importancia: tener al menos 3 candidatos viables (35 %), que todas
   las hojas de vida queden analizadas (25 %), mantener el proceso en movimiento (25 %) y evaluar con lo
   que de verdad valora la empresa (15 %).
3. **Opciones:** reintentar análisis, priorizar entrevistas, invitar a candidatos vinculados, volver
   deseable una habilidad escasa, ampliar la convocatoria, ajustar los pesos a lo aprendido, cerrar la
   vacante o seguir observando.
4. **Utilidad** de cada opción:

   ```
   utilidad = Σ (importancia de la meta × lo que falta para cumplirla × aporte de la opción)
              × probabilidad de éxito − costo
   ```

5. **Intención:** se compromete con la opción de mayor utilidad y arma un plan de pasos concretos. Si
   nada cambió desde el ciclo anterior, no repite la misma recomendación. Un análisis que sigue fallando
   no se reintenta más de 2 veces.

Si SIFCE usa Groq (`AI_PROVIDER=groq`), un modelo de lenguaje redacta la explicación del plan. La
decisión la toma siempre el algoritmo; la IA solo la pone en palabras. Sin IA se usa una plantilla.

## Cómo aprende el Calibrador

`whatever/agentes/aprendizaje.js`: regresión logística con descenso de gradiente estocástico.

1. Llega una decisión real: el candidato tenía formación 80, experiencia 60, habilidades 95, idiomas 70 y
   fue **seleccionado**.
2. El agente predice antes de mirar el resultado (por ejemplo, "62 %") y anota si acertó.
3. Corrige sus pesos un poco en la dirección del error.
4. Los pesos positivos, normalizados, son la **importancia aprendida** de cada criterio.

Con 30 decisiones o más se considera **confiable**. Entonces el Planificador puede recomendar ajustar los
pesos, y el administrador los aplica con un clic (se reparten dentro de los criterios de cada categoría
para que sumen 100).

**Práctica con un reclutador simulado:** como una empresa tarda meses en acumular decisiones, la página
permite definir en secreto qué valora un reclutador (por ejemplo, habilidades 55 %). El simulador decide
sobre candidatos ficticios con algo de azar, y el agente descubre esas preferencias solo con mirar las
decisiones. Con 200 decisiones suele quedar a menos de 10 puntos de la respuesta oculta.

## Archivos

| Capa | Archivo | Contenido |
|---|---|---|
| Model | `model/agent.model.js` | Bitácora (`agent_events`), memoria (`agent_knowledge`), consultas de percepción y candado para varias réplicas |
| Whatever | `whatever/agentes/plataforma.js` | Clase `Agente` (ciclo percibir → decidir → actuar) y `Plataforma` (registro, mensajes, eventos, relojes) |
| Whatever | `whatever/agentes/planificador.js`, `deliberacion.js`, `redactor.js` | Agente deliberativo |
| Whatever | `whatever/agentes/calibrador.js`, `aprendizaje.js` | Agente adaptativo |
| Whatever | `whatever/agentes/index.js` | Crea la plataforma, registra los dos agentes y expone `notificar(evento, datos)` |
| Whatever | `whatever/routes/agentes.routes.js`, `controllers/agentes.controller.js` | API `/api/v1/agentes` |
| View | `view/src/pages/AgentsPage.jsx` | Página "Agentes de IA" |
| View | `view/src/pages/vacancies/VacancyDetailPage.jsx` | Recomendación del Planificador en la pestaña Ranking |

SIFCE les avisa lo que pasa con `agentes.notificar(...)`: `postulacion_creada`
(applications.controller), `analisis_completado` (compatibilityService) y `etapa_cambiada`
(applications.controller).

Las tablas se crean solas al arrancar la API si la base es anterior (`CREATE TABLE IF NOT EXISTS`). Con
varias réplicas (Docker Swarm), un candado de PostgreSQL (`pg_try_advisory_lock`) evita que dos réplicas
ejecuten el mismo ciclo a la vez.

## API

| Método y ruta | Quién | Qué hace |
|---|---|---|
| `GET /agentes` | superadmin, admin, reclutador | Estado de la plataforma y de cada agente |
| `GET /agentes/eventos?desde=<id>` | superadmin, admin, reclutador | Bitácora (cada empresa ve solo la suya) |
| `POST /agentes/planificador/deliberar` | admin, reclutador | Delibera ahora (opcional `{ vacanteId }`) |
| `GET /agentes/planificador/planes` | admin, reclutador | Planes de las vacantes activas |
| `GET /agentes/planificador/vacantes/:id` | admin, reclutador | Plan de una vacante (404 si es de otra empresa) |
| `GET /agentes/calibrador` | admin, reclutador | Lo aprendido, curva de aprendizaje y pesos configurados |
| `POST /agentes/calibrador/aprender` | admin, reclutador | Aprende ahora de las decisiones reales nuevas |
| `POST /agentes/calibrador/simular` | admin, reclutador | `{ pesosOcultos, cantidad }` práctica con un reclutador simulado |
| `POST /agentes/calibrador/aplicar` | admin | Aplica los pesos aprendidos a los criterios de evaluación |
| `POST /agentes/calibrador/reiniciar` | admin | Olvida lo aprendido |

Variables (`whatever/.env`): `AGENTES_ACTIVOS` (por defecto `true`; en pruebas siempre en pausa),
`AGENTES_INTERVALO_PLANIFICADOR_MS` (60000) y `AGENTES_INTERVALO_CALIBRADOR_MS` (20000).

Métricas de Prometheus: `sifce_agent_cycles_total{agent}` y `sifce_agent_actions_total{agent, action}`.

Pruebas: `whatever/tests/agentes.test.js` (14). Cubren el aprendizaje, la deliberación, la API, el
aislamiento por empresa, los mensajes entre agentes y que solo el administrador aplique los pesos.

## Demostración paso a paso

1. `npm run dev:api` y `npm run dev:web`. Entrar como `admin@technova.demo` / `Demo1234!` → menú
   **Agentes de IA**. Se ven los dos agentes "esperando su próximo ciclo" con la cuenta regresiva.
2. **Planificador** → *Deliberar ahora*: por cada vacante se ven las creencias, las metas, la tabla de
   estrategias con su utilidad (la elegida resaltada), el plan y la explicación redactada por la IA.
3. **Calibrador** → definir un reclutador simulado (por ejemplo, habilidades 55, experiencia 25,
   formación 10, idiomas 10) → *Simular decisiones y aprender*. La gráfica muestra lo aprendido junto a
   la preferencia oculta y la curva de aprendizaje.
4. **Bitácora en vivo**: el Calibrador le avisa al Planificador (`inform`) y el Planificador vuelve a
   deliberar solo, ahora con la opción "Ajustar los pesos de evaluación a lo aprendido".
5. Decisión real: en **Vacantes → una vacante → Postulaciones**, cambiar un candidato a *Seleccionado*. En
   segundos la bitácora muestra "Aprendí de la decisión sobre…".
6. Como administrador, *Aplicar pesos aprendidos* → **Criterios de evaluación** ya tiene los pesos nuevos.
