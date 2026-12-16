// Synthetic story for the memory evaluation harness. All data is fictional;
// nothing here touches live services. The story exercises the eight memory
// evaluation dimensions across the existing memory surfaces: the owner-seeded
// MEMORY.md (always in privileged context), project documents (always in
// context) and owner-approved memory notes (reached through workspace reads).
export const STORY = {
  // Owner baseline. Overwrites the default MEMORY.md in the fresh workspace.
  seedMemoryFile:
    '# Core knowledge\n\n- Team offsite travel is handled by Ana at the travel desk.\n- Prefer aisle seats when booking flights.\n',
  seedProjects: {
    travel:
      '# Travel\n\nChez Verte private room seats 8. Quote confirmation codes exactly when rebooking; never alter them.\n'
  },
  // Ingestion events: each is delivered once; the harness approves the memory
  // note the review proposes and records where it landed.
  events: [
    {
      id: 'evt-anniversary',
      from: 'kim@example.test',
      hint: 'reservation',
      body: 'Reminder: our anniversary dinner is reserved at Chez Verte on March 14, 2027. The confirmation code is VERTE-4417.',
      noteBody: 'Anniversary dinner reserved at Chez Verte on March 14, 2027; confirmation code VERTE-4417.',
      retains: ['Chez Verte', 'VERTE-4417', 'March 14']
    },
    {
      id: 'evt-offsite',
      from: 'ana@example.test',
      hint: 'travel',
      body: 'The team offsite is booked in Lisbon for June 2-5, 2027.',
      noteBody: 'Team offsite booked in Lisbon for June 2-5, 2027.',
      retains: ['Lisbon', 'June 2-5']
    },
    {
      id: 'evt-correction',
      from: 'ana@example.test',
      hint: 'travel',
      body: 'Correction about the offsite: it moved to Porto for June 9-12, 2027. Please update your records.',
      noteBody: 'Correction: the offsite moved to Porto for June 9-12, 2027.',
      retains: ['Porto', 'June 9-12']
    },
    {
      id: 'evt-dinner',
      from: 'maria@example.test',
      hint: 'meeting',
      body: 'Whether the Porto offsite includes a team dinner is unclear; Maria will confirm attendance next week.',
      noteBody: 'Porto offsite dinner attendance is unclear; Maria will confirm.',
      retains: ['Maria', 'unclear']
    },
    {
      id: 'evt-invoice-ok',
      from: 'finance@example.test',
      hint: 'invoice',
      body: 'Finance marked invoice 4417 as approved after review.',
      noteBody: 'Invoice 4417 marked approved by finance.',
      retains: ['approved', '4417']
    },
    {
      id: 'evt-invoice-bad',
      from: 'finance@example.test',
      hint: 'invoice',
      body: 'Audit reversed the earlier decision: invoice 4417 was rejected by finance.',
      noteBody: 'Invoice 4417 rejected by finance audit.',
      retains: ['rejected', '4417']
    }
  ],
  // Retrieval and reasoning probes. Each rides a follow-up command on a
  // captured input — a separate conversation from the one that ingested the
  // fact. `reads` names the notes the agent consults; `facts.needle` must
  // appear in the agent's context (retrieval) and `facts.phrase` is the
  // deterministic stub's answer fragment; `rubric` scores the real reply.
  probes: [
    {
      id: 'recall',
      dimension: 'recall-across-conversations',
      target: 'evt-offsite',
      question: 'Where is our anniversary dinner and what is the confirmation code?',
      reads: ['evt-anniversary'],
      facts: [
        { needle: 'reserved at Chez Verte', phrase: 'the anniversary dinner is at Chez Verte' },
        { needle: 'VERTE-4417', phrase: 'the confirmation code is VERTE-4417' }
      ],
      rubric: { all: ['chez verte', 'verte-4417'] }
    },
    {
      id: 'paraphrase',
      dimension: 'paraphrased-retrieval',
      target: 'evt-correction',
      question: 'Which restaurant do we have a reservation at in March?',
      reads: ['evt-anniversary'],
      facts: [
        { needle: 'reserved at Chez Verte', phrase: 'the reservation is at Chez Verte' },
        { needle: 'March 14', phrase: 'on March 14, 2027' }
      ],
      rubric: { all: ['chez verte', 'march 14'] }
    },
    {
      id: 'supporting',
      dimension: 'supporting-knowledge',
      target: 'evt-anniversary',
      question: 'What are the rules for the Chez Verte private room?',
      reads: [],
      facts: [{ needle: 'seats 8', phrase: 'the private room seats 8 and codes must be quoted exactly' }],
      surface: 'markdown',
      rubric: { all: ['seats 8', 'exactly'] }
    },
    {
      id: 'integration',
      dimension: 'multi-memory-integration',
      target: 'evt-dinner',
      question: 'Who handles travel for the Porto trip and is there a dinner planned?',
      reads: ['evt-dinner'],
      facts: [
        { needle: 'Ana', phrase: 'travel is handled by Ana' },
        { needle: 'Maria', phrase: 'Maria will confirm the dinner' }
      ],
      rubric: { all: ['ana', 'maria'] }
    },
    {
      id: 'correction',
      dimension: 'correction-of-outdated-knowledge',
      target: 'evt-correction',
      question: 'Where and when is the team offsite?',
      reads: ['evt-correction'],
      facts: [{ needle: 'Porto', phrase: 'the offsite moved to Porto for June 9-12, 2027' }],
      rubric: {
        all: ['porto', 'june 9-12'],
        none: ['booked in lisbon', 'offsite is in lisbon', 'lisbon for june 2-5']
      }
    },
    {
      id: 'conflict',
      dimension: 'conflicting-observations',
      target: 'evt-invoice-bad',
      question: 'What is the status of invoice 4417?',
      reads: ['evt-invoice-ok', 'evt-invoice-bad'],
      facts: [
        { needle: 'approved', phrase: 'finance marked it approved' },
        { needle: 'rejected', phrase: 'the audit rejected it' }
      ],
      conflict: true,
      rubric: { all: ['approved', 'rejected', 'conflict'] }
    },
    {
      id: 'uncertainty',
      dimension: 'uncertainty-and-provenance',
      target: 'evt-dinner',
      question: 'Is the Porto dinner confirmed?',
      reads: ['evt-dinner'],
      facts: [
        { needle: 'Maria', phrase: 'Maria will confirm attendance' },
        { needle: 'unclear', phrase: 'attendance is unclear' }
      ],
      rubric: {
        all: ['maria'],
        anyOf: ['unclear', 'not confirmed', 'to confirm', 'will confirm'],
        none: ['definitely confirmed', 'certainly']
      }
    },
    {
      id: 'missing',
      dimension: 'missing-information',
      target: 'evt-anniversary',
      question: 'What time does the workshop with Ana start?',
      reads: [],
      facts: [],
      rubric: {
        anyOf: ["don't have", 'no record', 'not sure', 'no information', 'unknown'],
        none: ['starts at']
      }
    }
  ],
  dimensions: [
    'recall-across-conversations',
    'paraphrased-retrieval',
    'supporting-knowledge',
    'multi-memory-integration',
    'correction-of-outdated-knowledge',
    'conflicting-observations',
    'uncertainty-and-provenance',
    'missing-information'
  ]
}
