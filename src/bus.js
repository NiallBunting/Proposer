import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'

export class Bus {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS checkpoints(job TEXT PRIMARY KEY,last INTEGER);
      CREATE TABLE IF NOT EXISTS chat_windows(thread TEXT PRIMARY KEY, through_id INTEGER, skipped_id INTEGER);
      CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,title TEXT,project TEXT,archived INTEGER DEFAULT 0);
      INSERT OR IGNORE INTO threads(id,title,project) VALUES('main','General','');
      CREATE TABLE IF NOT EXISTS secrets(key BLOB);
      CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY, topic TEXT, origin TEXT UNIQUE, metadata TEXT,
        trust TEXT, parent INTEGER REFERENCES events(id), hops INTEGER,
        created TEXT DEFAULT CURRENT_TIMESTAMP, state TEXT, attempts INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS reflections(event INTEGER PRIMARY KEY, model TEXT, due INTEGER, thread TEXT UNIQUE);
      CREATE TABLE IF NOT EXISTS quarantine(event INTEGER PRIMARY KEY, raw TEXT, rejected TEXT);
      CREATE TABLE IF NOT EXISTS reader_drafts(
        event INTEGER, input INTEGER, round INTEGER, subject TEXT, body TEXT,
        PRIMARY KEY(event,round));
      CREATE INDEX IF NOT EXISTS drafts_input ON reader_drafts(input);
      CREATE TABLE IF NOT EXISTS contacts(value TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS contact_requests(event INTEGER PRIMARY KEY,address TEXT UNIQUE,domain TEXT,expires INTEGER DEFAULT (unixepoch()+86400));
      CREATE TABLE IF NOT EXISTS owner_controls(name TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS file_grants(path TEXT PRIMARY KEY, dev INTEGER, ino INTEGER);
      CREATE TABLE IF NOT EXISTS interviews(event INTEGER PRIMARY KEY,binding TEXT,history TEXT,pending TEXT);
      CREATE TABLE IF NOT EXISTS shared_summaries(input INTEGER,event INTEGER,round INTEGER,slot INTEGER,PRIMARY KEY(input,event,round,slot));
      CREATE TABLE IF NOT EXISTS review_failures(event INTEGER, at TEXT DEFAULT CURRENT_TIMESTAMP, detail TEXT);
      CREATE INDEX IF NOT EXISTS review_failure_event ON review_failures(event);
      CREATE TABLE IF NOT EXISTS trace(event INTEGER, at TEXT DEFAULT CURRENT_TIMESTAMP, detail TEXT);
      CREATE INDEX IF NOT EXISTS reflection_reports ON trace(event) WHERE json_extract(detail,'$.actor')='reflection';
      CREATE INDEX IF NOT EXISTS trace_event ON trace(event);
      CREATE INDEX IF NOT EXISTS chat_thread ON events(coalesce(json_extract(metadata,'$.thread'),'main'))
        WHERE topic='chat.received';
      CREATE INDEX IF NOT EXISTS events_parent ON events(parent);
      CREATE INDEX IF NOT EXISTS events_state ON events(state);
      CREATE TABLE IF NOT EXISTS operations(
        token TEXT PRIMARY KEY, event INTEGER UNIQUE, actor TEXT, plan TEXT, state TEXT, approved INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS approval_deadlines(event INTEGER PRIMARY KEY, expires INTEGER);
      CREATE INDEX IF NOT EXISTS approval_due ON approval_deadlines(expires);
      CREATE TRIGGER IF NOT EXISTS pending_action AFTER INSERT ON operations WHEN NEW.state='pending'
        BEGIN INSERT INTO approval_deadlines VALUES(NEW.event,unixepoch()+86400); END;
      CREATE TRIGGER IF NOT EXISTS action_wait AFTER UPDATE OF state ON operations
        WHEN NEW.state='pending' AND OLD.state!='pending'
        BEGIN INSERT INTO approval_deadlines VALUES(NEW.event,unixepoch()+86400); END;
      CREATE TRIGGER IF NOT EXISTS action_decided AFTER UPDATE OF state ON operations
        WHEN OLD.state='pending' AND NEW.state!='pending'
        BEGIN DELETE FROM approval_deadlines WHERE event=NEW.event; END;
      CREATE TRIGGER IF NOT EXISTS disclosure_wait AFTER UPDATE OF state ON events
        WHEN NEW.state='disclosure' AND OLD.state!='disclosure'
        BEGIN INSERT INTO approval_deadlines VALUES(NEW.id,unixepoch()+86400); END;
      CREATE TRIGGER IF NOT EXISTS disclosure_decided AFTER UPDATE OF state ON events
        WHEN OLD.state='disclosure' AND NEW.state!='disclosure'
        BEGIN DELETE FROM approval_deadlines WHERE event=NEW.id; END;
      -- Recover the request time for journals created before deadlines existed.
      INSERT OR IGNORE INTO approval_deadlines
        SELECT e.id, unixepoch(coalesce((SELECT max(at) FROM trace WHERE event=e.id AND
          (json_extract(detail,'$.state')='pending' OR json_extract(detail,'$.gate')='proposal'
           OR json_extract(detail,'$.outcome') LIKE 'Awaiting % approval')),e.created))+86400
        FROM events e LEFT JOIN operations o ON o.event=e.id
        WHERE e.state='disclosure' OR o.state='pending';
      CREATE TABLE IF NOT EXISTS versions(
        event INTEGER PRIMARY KEY, file TEXT, actor TEXT, before TEXT, after TEXT,
        at TEXT DEFAULT CURRENT_TIMESTAMP);
    `)
    this.run('INSERT INTO secrets SELECT ? WHERE NOT EXISTS (SELECT 1 FROM secrets)', randomBytes(32))
  }

  expireApprovals(now = Date.now()) {
    const due = 'SELECT event FROM approval_deadlines WHERE expires<=?'
    const seconds = Math.floor(now / 1000)
    if (!this.one(due, seconds) && !this.one('SELECT 1 FROM contact_requests WHERE expires<=?', seconds))
      return false
    const sweep = () => {
      for (const { event } of this.all(
        'DELETE FROM contact_requests WHERE expires<=? RETURNING event',
        seconds
      ))
        this.log(event, { actor: 'host', outcome: 'Contact request expired after 24 hours' })
      for (const { event } of this.all(due, seconds)) {
        const rejected = this.run(
          "UPDATE operations SET state='rejected',approved=0 WHERE event=? AND state='pending'",
          event
        )
        const outcome = 'Approval expired after 24 hours'
        if (rejected.changes) {
          this.log(event, { actor: 'host', state: 'rejected', outcome })
          continue
        }
        // Reserved answers are Unknown until shared. Preserve earlier owner decisions.
        this.run("UPDATE interviews SET pending='[]' WHERE event=?", event)
        this.run("UPDATE events SET state='agent' WHERE id=? AND state='disclosure'", event)
        this.log(event, { actor: 'host', outcome: outcome + '. Unanswered disclosures declined.' })
      }
      return true
    }
    return this.db.isTransaction ? sweep() : this.transaction(sweep)
  }

  run(sql, ...args) {
    return this.db.prepare(sql).run(...args)
  }
  one(sql, ...args) {
    return this.db.prepare(sql).get(...args)
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args)
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  publish(topic, origin, metadata, parent, { backfill = false } = {}) {
    const hops = parent ? parent.hops + 1 : 0
    if (hops > 4) throw Error('event depth exceeded')
    const state = parent || backfill ? 'done' : 'queued'
    const inserted = this.run(
      `INSERT INTO events(topic,origin,metadata,trust,parent,hops,state)
      VALUES(?,?,?,'unverified',?,?,?) ON CONFLICT(origin) DO NOTHING`,
      topic,
      origin,
      JSON.stringify(metadata),
      parent?.id ?? null,
      hops,
      state
    )
    if (backfill && !inserted.changes) return null
    return this.one('SELECT * FROM events WHERE origin=?', origin)
  }

  log(id, detail) {
    this.run('INSERT INTO trace(event,detail) VALUES(?,?)', id, JSON.stringify(detail))
    this.onStep?.()
  }

  trace(id) {
    return {
      event: this.one('SELECT * FROM events WHERE id=?', id),
      steps: this.all('SELECT at,detail FROM trace WHERE event=? ORDER BY rowid', id).map((row) => ({
        at: row.at,
        ...JSON.parse(row.detail)
      })),
      children: this.all('SELECT * FROM events WHERE parent=?', id)
    }
  }
}

// Only owner steering resets a running budget. Automatic continuations carry
// their predecessor's count, even if the older event is later pruned.
export function usedTurns(steps, meta) {
  let used = meta.turnsCarried ?? 0
  for (const step of steps) {
    if (step.actor === 'owner' && step.steer) used = 0
    if (step.proposerRequest) used++
  }
  return used
}

// One outstanding human approval per input and its entire event tree. Counts
// decisions waiting on the owner or reviewer — internal proposals, outputs,
// inspections and held text answers — on the original root input and every
// descendant, however deep the operation is nested (commands, staged
// proposals and outputs each attach to events). Allow-mode externals need no
// decision and structured reader answers are never held, so neither consumes
// a slot. The simultaneous local-rule note keeps its own memory.requested
// event by design and is excluded.
//
// The host gate and the model-facing approval view read these same rows, so
// what the model is told cannot drift from what staging enforces. A
// transition that would create an approval passes exceptToken to exclude the
// operation it is transitioning.
export function approvalRows(bus, eventId, exceptToken = null) {
  // Resolve the original root input: the check covers the whole tree no
  // matter which related event initiates it. The hops ceiling bounds the walk
  // and the strict-increase condition below keeps the recursion finite.
  let root = eventId
  for (let depth = 0; depth < 8; depth++) {
    const row = bus.one('SELECT parent, hops FROM events WHERE id=?', root)
    if (!row || row.parent == null || row.hops === 0) break
    root = row.parent
  }
  // PA messages are independent roots but share one decision slot per thread.
  const chat = bus.one("SELECT metadata FROM events WHERE id=? AND topic='chat.received'", root)
  const scope = chat ? (JSON.parse(chat.metadata).thread ?? 'main') : root
  const roots = chat
    ? "topic='chat.received' AND coalesce(json_extract(metadata,'$.thread'),'main')=?"
    : 'id=?'
  const tree = `WITH RECURSIVE tree(id, hops) AS (
      SELECT id, hops FROM events WHERE ${roots}
      UNION ALL
      SELECT e.id, e.hops FROM events e JOIN tree t ON e.parent=t.id
      WHERE e.hops > t.hops AND e.topic != 'memory.requested'
    )`
  return {
    operations: bus.all(
      `${tree}
       SELECT token,event,actor,state,json_extract(plan,'$.call.tool') AS tool FROM operations
       WHERE event IN (SELECT id FROM tree)
       AND (? IS NULL OR token<>?)
       AND (
         (state='pending'
           AND NOT coalesce(json_extract(plan,'$.external')=1 AND json_extract(plan,'$.policy')='allow', 0))
         OR (state='evaluating' AND coalesce(json_extract(plan,'$.policy')='ask', 0))
       )`,
      scope,
      exceptToken,
      exceptToken
    ),
    heldAnswers: bus.one(
      `${tree}
       SELECT count(*) AS n FROM interviews WHERE pending!='[]' AND event IN (SELECT id FROM tree)`,
      scope
    ).n
  }
}

export function pendingApproval(bus, eventId, exceptToken = null) {
  const { operations, heldAnswers } = approvalRows(bus, eventId, exceptToken)
  return operations.length > 0 || heldAnswers > 0
}

// Capture the exact pending token before the model runs. Never give it to the model.
// PA messages are independent inputs, so only offer an unambiguous thread-local draft.
export function revisionTarget(bus, id) {
  const event = bus.one('SELECT topic,metadata FROM events WHERE id=?', id)
  const chat = event.topic === 'chat.received'
  const rows = approvalRows(bus, id).operations
  if (chat && rows.some((row) => row.event >= id)) return
  if (rows.length !== 1) return
  const [row] = rows
  if (row.state !== 'pending' || ![chat ? 'pa' : 'proposer', 'external'].includes(row.actor)) return
  return row
}
