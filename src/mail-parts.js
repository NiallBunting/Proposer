export function mailParts(raw) {
  let body = raw.body || ''
  let subject = raw.subject
  if (subject === undefined) {
    const cut = body.indexOf('\n')
    if (raw.key === undefined || cut < 0) return { ...raw, subject: '', text: body }
    subject = body.slice(0, cut)
    body = body.slice(cut + 1)
  } else if (body.startsWith(subject + '\n')) {
    body = body.slice(subject.length + 1)
  }
  return { ...raw, subject, text: body }
}
