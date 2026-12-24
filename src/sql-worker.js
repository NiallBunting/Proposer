// The WASM engine sees only a fresh in-memory database. Never pass it a
// journal connection, a path, or any application callbacks.
import { parentPort, workerData } from 'node:worker_threads'
import init from '@sqlite.org/sqlite-wasm'

const functions = new Set(
  'abs avg coalesce count date datetime dense_rank glob group_concat ifnull instr julianday lag lead length like lower ltrim max min nullif rank replace round row_number rtrim strftime substr substring sum time total trim typeof unixepoch upper'.split(
    ' '
  )
)
const schema = {
  inputs: 'id INTEGER PRIMARY KEY, topic TEXT, received_at TEXT, sender TEXT, summary TEXT',
  projects: 'name TEXT PRIMARY KEY',
  tasks: 'project TEXT, title TEXT, status TEXT, input_id INTEGER'
}

async function run({ query, tables }) {
  const { oo1, capi: c } = await init({ printErr: () => {}, print: () => {} })
  const db = new oo1.DB(':memory:')
  db.exec('PRAGMA temp_store=MEMORY; PRAGMA hard_heap_limit=33554432; BEGIN')
  for (const [name, columns] of Object.entries(schema)) {
    db.exec('CREATE TABLE ' + name + '(' + columns + ')')
    const insert = db.prepare(
      'INSERT INTO ' +
        name +
        ' VALUES (' +
        columns
          .split(',')
          .map(() => '?')
          .join() +
        ')'
    )
    for (const row of tables[name]) insert.bind(row).stepReset()
    insert.finalize()
  }
  db.exec('COMMIT; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
  for (const [limit, value] of Object.entries({
    LENGTH: 65536,
    COLUMN: 32,
    EXPR_DEPTH: 40,
    COMPOUND_SELECT: 8,
    ATTACHED: 0,
    VARIABLE_NUMBER: 0,
    LIKE_PATTERN_LENGTH: 256,
    VDBE_OP: 20000
  }))
    c.sqlite3_limit(db, c['SQLITE_LIMIT_' + limit], value)
  const authorize = (_, action, table, fn, database) => {
    if (
      action === c.SQLITE_SELECT ||
      (action === c.SQLITE_READ && (!database || database === 'main') && Object.hasOwn(schema, table)) ||
      (action === c.SQLITE_FUNCTION && functions.has(fn))
    )
      return c.SQLITE_OK
    return c.SQLITE_DENY
  }
  if (c.sqlite3_set_authorizer(db, authorize, 0) !== c.SQLITE_OK) throw Error()
  let remaining = 2000
  c.sqlite3_progress_handler(db, 1000, () => (--remaining <= 0 ? 1 : 0), 0)
  const stmt = db.prepare(query)
  if (!c.sqlite3_stmt_readonly(stmt.pointer) || !stmt.columnCount) throw Error()
  const columns = stmt.getColumnNames([])
  const rows = []
  let bytes = Buffer.byteLength(JSON.stringify(columns))
  let truncated = false
  while (stmt.step()) {
    const row = stmt.get([]).map((v) => {
      if (typeof v === 'bigint') return String(v)
      if (v === null || typeof v === 'string' || Number.isFinite(v)) return v
      throw Error()
    })
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1
    if (rows.length === 100 || bytes > 16000) {
      if (!rows.length) throw Error()
      truncated = true
      break
    }
    rows.push(row)
  }
  return { columns, rows, truncated }
}

try {
  parentPort.postMessage(await run(workerData))
} catch {
  // Never forward engine errors or rejected fragments.
  parentPort.postMessage(null)
}
