// Optional model-authored working notes are evidence only. They never drive
// execution, approval or the test for whether a dependency is satisfied.
const lists = ['remaining', 'completed', 'questions', 'decisions', 'dependencies']
const line = (text) =>
  typeof text === 'string' && text.trim() && text.length <= 300 && !/[\x00-\x1f]/.test(text)
export function validProgress(value) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    line(value.objective) &&
    Object.keys(value).every(
      (key) =>
        key === 'objective' ||
        (lists.includes(key) && Array.isArray(value[key]) && value[key].length <= 8 && value[key].every(line))
    )
  )
}

export function progressSchema() {
  const item = { type: 'string', minLength: 1, maxLength: 300 }
  return {
    type: 'object',
    required: ['objective'],
    additionalProperties: false,
    description:
      'Optional for complex work. Replace the working summary with the objective, remaining and completed success criteria, decisions, open questions and dependencies. Mark only verified outcomes complete. Keep lasting checklists in project Markdown using permitted edits.',
    properties: {
      objective: item,
      ...Object.fromEntries(lists.map((key) => [key, { type: 'array', maxItems: 8, items: item }]))
    }
  }
}

// Reconstruct from retained journal entries, even when the source turn has
// fallen out of previousActivity. Never read an unrelated model or project.
export function conversationState(bus, event, meta) {
  const scope = `e.topic='chat.received' AND json_extract(e.metadata,'$.thread')=?
    AND json_extract(e.metadata,'$.model')=? AND json_extract(e.metadata,'$.project')=? AND e.id<=?`
  const params = [meta.thread, meta.model, meta.project, event.id]
  const latest = bus.one(
    `SELECT t.detail FROM trace t JOIN events e ON e.id=t.event
    WHERE ${scope} AND json_type(t.detail,'$.progress')='object'
    ORDER BY e.id DESC,t.rowid DESC LIMIT 1`,
    ...params
  )
  const progress = latest && JSON.parse(latest.detail).progress
  const corrections = bus
    .all(
      `SELECT json_extract(t.detail,'$.steer') AS text
    FROM events e JOIN trace t ON e.id=t.event WHERE ${scope} AND e.id<?
    AND json_extract(t.detail,'$.actor')='owner' AND json_type(t.detail,'$.steer')='text'
    ORDER BY e.id DESC,t.rowid DESC LIMIT 4`,
      ...params,
      event.id
    )
    .reverse()
    .map(({ text }) => text.slice(0, 500).toWellFormed())
  if (!progress && !corrections.length) return
  return { ...(validProgress(progress) && { progress }), corrections }
}
