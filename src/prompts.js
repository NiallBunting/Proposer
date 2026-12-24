import { bundled } from './defaults.js'
export * from './tool-definitions.js'

export function loadPrompts(source) {
  function read(name) {
    const text = source(name).trimEnd()
    if (!text.trim()) throw Error('Empty prompt: ' + name + '.md')
    return text
  }
  // Preserve the original line breaks around shared instructions and at prompt boundaries.
  const shared = read('shared_rules') + '\n'
  function agent(name) {
    const parts = read(name).split('{{shared_rules}}')
    if (parts.length !== 2) throw Error(name + '.md needs exactly one {{shared_rules}} marker')
    return parts.join(shared)
  }

  const hintSystem = read('hint_word_agent') + '\n'
  const triageSystem = agent('proposer_agent') + '\n'
  const safeSystem = read('reader_agent')
  const textSystem = read('reader_text')
  const reviewInstruction = read('review')
  const dreamerRules = read('dreamer/rules')
  const condensation = read('dreamer/condense')
  if (!condensation.includes('{{cap}}')) throw Error('dreamer/condense.md needs a {{cap}} marker')
  return {
    reflect: read('reflect'),
    hintSystem,
    triageSystem,
    safeSystem,
    textSystem,
    pipeSystem: read('reader_pipe'),
    transformSystem: read('reader_transform'),
    chatSystem: agent('pa_agent'),
    preview: { triage: triageSystem, hint: hintSystem, safe: safeSystem, text: textSystem },
    revisionInstructions: read('revision'),
    watchedEdit: read('watched_edit'),
    reviewInstruction,
    reviewSystem: reviewInstruction + ' ' + read('review_response'),
    scheduleSystem: read('schedule_agent'),
    scheduleFollowUp: read('schedule_follow_up'),
    workerRules: read('worker_rules'),
    defaultPersona: source('dreamer/dreamer_agent'),
    dreamerRules,
    condensePrompt: (cap) => dreamerRules + ' ' + condensation.replaceAll('{{cap}}', String(cap)),
    jobs: {
      assimilation: read('dreamer/assimilation'),
      consolidation: read('dreamer/consolidation'),
      reflection: read('dreamer/reflection'),
      anticipation: read('dreamer/anticipation'),
      prioritisation: read('dreamer/prioritisation')
    }
  }
}

export const defaults = loadPrompts(bundled)
export const { chatSystem, triageSystem, reviewInstruction, defaultPersona, jobs } = defaults
