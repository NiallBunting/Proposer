import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'

export class Bus {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS checkpoints(job TEXT PRIMARY KEY,last INTEGER);
      CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,title TEXT,project TEXT,archived INTEGER DEFAULT 0);
      INSERT OR IGNORE INTO threads(id,title,project) VALUES('main','General','');
      CREATE TABLE IF NOT EXISTS secrets(key BLOB);
      CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY, topic TEXT, origin TEXT UNIQUE, metadata TEXT,
        trust TEXT, parent INTEGER REFERENCES events(id), hops INTEGER,
        created TEXT DEFAULT CURRENT_TIMESTAMP, state TEXT, attempts INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS quarantine(event INTEGER PRIMARY KEY, raw TEXT, rejected TEXT);
      CREATE TABLE IF NOT EXISTS trace(event INTEGER, at TEXT DEFAULT CURRENT_TIMESTAMP, detail TEXT);
      CREATE INDEX IF NOT EXISTS trace_event ON trace(event);
      CREATE INDEX IF NOT EXISTS events_parent ON events(parent);
      CREATE INDEX IF NOT EXISTS events_state ON events(state);
      CREATE TABLE IF NOT EXISTS operations(
        token TEXT PRIMARY KEY, event INTEGER UNIQUE, actor TEXT, plan TEXT, state TEXT, approved INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS versions(
        event INTEGER PRIMARY KEY, file TEXT, actor TEXT, before TEXT, after TEXT,
        at TEXT DEFAULT CURRENT_TIMESTAMP);
    `)
    this.run('INSERT INTO secrets SELECT ? WHERE NOT EXISTS (SELECT 1 FROM secrets)', randomBytes(32))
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

  publish(topic, origin, metadata, parent) {
    const hops = parent ? parent.hops + 1 : 0
    if (hops > 4) throw Error('event depth exceeded')
    const state = parent ? 'done' : 'queued'
    this.run(
      `INSERT INTO events(topic,origin,metadata,trust,parent,hops,state)
      VALUES(?,?,?,'unverified',?,?,?) ON CONFLICT(origin) DO NOTHING`,
      topic,
      origin,
      JSON.stringify(metadata),
      parent?.id ?? null,
      hops,
      state
    )
    return this.one('SELECT * FROM events WHERE origin=?', origin)
  }

  log(id, detail) {
    this.run('INSERT INTO trace(event,detail) VALUES(?,?)', id, JSON.stringify(detail))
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
