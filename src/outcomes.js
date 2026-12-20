// Only count explicit decisions. Expiry is recorded as a host rejection.
// Keep proposal arguments, reader replies and private paths out of this channel.
export function recentDecisions(bus, input, connection) {
  if (!connection) return []
  return bus.all(
    `WITH recent AS (
      SELECT json_extract(o.plan,'$.call.tool') AS tool, o.state AS result
      FROM events e JOIN operations o ON o.event=e.id
      WHERE e.id<? AND (e.topic=? OR e.topic='proposal.requested')
        AND json_extract(e.metadata,'$.connection')=?
        AND o.actor IN ('proposer','external') AND json_extract(o.plan,'$.policy')='ask'
        AND ((o.state='executed' AND o.approved=1) OR
          (o.state='rejected' AND EXISTS (
            SELECT 1 FROM trace t WHERE t.event=e.id AND json_extract(t.detail,'$.state')='rejected'
            AND json_extract(t.detail,'$.token')=o.token)))
      ORDER BY e.id DESC LIMIT 20
    ) SELECT tool, sum(result='executed') AS approvedAndExecuted, sum(result='rejected') AS declined
      FROM recent GROUP BY tool ORDER BY tool`,
    input.id,
    input.topic,
    connection
  )
}
