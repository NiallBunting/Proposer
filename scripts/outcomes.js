// Aggregate retained journal history without starting workers or opening connections.
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { home } from '../src/storage.js'

const days = Number(process.argv[2] ?? 7)
if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw Error('Choose 1 to 365 days.')
const db = new DatabaseSync(join(home(), 'workspace', 'journal.sqlite'), { readOnly: true })
try {
  const rows = db
    .prepare(
      `
    SELECT json_extract(o.plan,'$.call.tool') AS tool,
      count(*) AS proposed,
      sum(o.state='executed') AS executed,
      sum(o.state='executed' AND o.approved=1 AND json_extract(o.plan,'$.policy')='ask') AS approvedAndExecuted,
      sum(o.state='rejected' AND EXISTS (
        SELECT 1 FROM trace t WHERE t.event=e.id AND json_extract(t.detail,'$.state')='rejected'
        AND json_extract(t.detail,'$.token')=o.token)) AS declined,
      sum(o.state='pending') AS waiting,
      sum(o.state IN ('failed','uncertain','blocked','conflict')) AS problems
    FROM operations o JOIN events e ON e.id=o.event
    WHERE e.created >= datetime('now',?) AND o.actor IN ('proposer','pa','external','scheduler','inspection','dream')
    GROUP BY tool ORDER BY proposed DESC,tool`
    )
    .all('-' + days + ' days')
  const count = (...tools) =>
    rows.reduce((sum, row) => sum + (tools.includes(row.tool) ? row.executed : 0), 0)
  console.log('Retained operations over the last', days, 'days')
  console.table(rows)
  console.log(
    'Tasks added',
    count('projects.create_task', 'projects.add_task'),
    '· marked complete',
    count('projects.complete_task')
  )
  console.log(
    'In-place edits',
    count('files.edit', 'workspace.edit'),
    '· watched files created',
    count('files.create')
  )
  console.log('Review effort indicators only. Check the input timeline for usefulness and actual work saved.')
} finally {
  db.close()
}
