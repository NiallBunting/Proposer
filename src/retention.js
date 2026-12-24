// Retain origin keys and monotonic event IDs for deduplication and dream checkpoints.
// Versions have a separate lifetime. Only the project key is needed for history.
export function expire(bus, { eventDays, conversationDays }, now) {
  const cutoff = (days) =>
    new Date(now.getTime() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ')
  return bus.transaction(() => {
    bus.db.exec(`CREATE TEMP TABLE IF NOT EXISTS expired_ids(id INTEGER PRIMARY KEY);
      DELETE FROM expired_ids;`)
    const settled = `NOT EXISTS (SELECT 1 FROM events review JOIN operations edit ON edit.event=review.id
      WHERE review.parent=e.id AND review.topic='reflection.edit' AND edit.state IN ('pending','authorised','writing'))
      AND e.state IN ('done','failed','no_action_needed','cancelled') AND (o.state IS NULL OR o.state IN
      ('executed','rejected','blocked','failed','conflict','skipped','superseded'))`
    if (eventDays)
      bus.run(
        `INSERT INTO expired_ids SELECT e.id FROM events e LEFT JOIN operations o ON e.id=o.event
      WHERE e.parent IS NULL AND e.topic NOT IN ('expired','chat.received') AND e.created<? AND ${settled}
      AND NOT EXISTS (SELECT 1 FROM events child WHERE child.parent=e.id AND child.state IN ('agent','after_yield','disclosure','waiting_approval'))
      AND NOT EXISTS (SELECT 1 FROM events child JOIN operations op ON op.event=child.id
        WHERE child.parent=e.id AND op.state IN ('pending','evaluating','authorised','writing','dispatching','uncertain'))`,
        cutoff(eventDays)
      )
    if (conversationDays) {
      const thread = "coalesce(json_extract(e.metadata,'$.thread'),'main')"
      bus.run(
        `INSERT INTO expired_ids SELECT e.id FROM events e WHERE topic='chat.received' AND ${thread} IN
        (SELECT ${thread} FROM events e LEFT JOIN operations o ON e.id=o.event WHERE e.topic='chat.received'
        GROUP BY ${thread} HAVING max(e.created)<? AND min(${settled}
        AND NOT EXISTS (SELECT 1 FROM events child JOIN operations op ON op.event=child.id
          WHERE child.parent=e.id AND child.topic='proposal.requested'
          AND op.state IN ('pending','evaluating','authorised','writing','dispatching','uncertain')))=1)`,
        cutoff(conversationDays)
      )
      const expiredThreads = `(SELECT ${thread} FROM events e JOIN expired_ids USING(id) WHERE topic='chat.received')`
      bus.run(`DELETE FROM chat_windows WHERE thread IN ${expiredThreads}`)
      const old = 'id IN ' + expiredThreads
      bus.run(`DELETE FROM threads WHERE id!='main' AND ${old}`)
      bus.run(`UPDATE threads SET title='General',project='',archived=0 WHERE id='main' AND ${old}`)
    }
    bus.db.exec(`INSERT OR IGNORE INTO expired_ids WITH RECURSIVE tree(id) AS
      (SELECT id FROM expired_ids UNION ALL SELECT events.id FROM events JOIN tree ON events.parent=tree.id)
      SELECT id FROM tree;
      DELETE FROM review_failures WHERE event IN expired_ids;
      DELETE FROM reflections WHERE event IN expired_ids;
      DELETE FROM trace WHERE event IN expired_ids;
      DELETE FROM shared_summaries WHERE event IN expired_ids OR input IN expired_ids;
      DELETE FROM interviews WHERE event IN expired_ids;
      DELETE FROM contact_requests WHERE event IN expired_ids;
      DELETE FROM reader_drafts WHERE event IN expired_ids OR input IN expired_ids;
      DELETE FROM quarantine WHERE event IN expired_ids;
      DELETE FROM operations WHERE event IN expired_ids AND event NOT IN (SELECT event FROM versions);
      UPDATE operations SET plan=json_object('call',json_object('project',json_extract(plan,'$.call.project')))
        WHERE event IN expired_ids;`)
    return bus.run("UPDATE events SET topic='expired',metadata='{}' WHERE id IN expired_ids").changes
  })
}
