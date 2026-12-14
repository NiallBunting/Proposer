// Older workspaces could attach two regular models to different roles.
// Preserve those destinations until the owner pauses one.
export function activeModels(connections) {
  const enabled = connections.filter((c) => c.type === 'model' && c.enabled)
  const regular = enabled.filter((c) => (c.provider ?? 'regular') === 'regular')
  const jev = enabled.find((c) => c.provider === 'jev')
  const chat = regular.length === 1 ? regular[0] : regular.find((c) => c.chat)
  const review = jev ?? (regular.length === 1 ? regular[0] : regular.find((c) => c.propose))
  const readers = {}
  for (const c of enabled) {
    if (c.provider === 'reader') readers.normal = c
    if (c.provider === 'reader-jev') readers.jev = c
  }
  // The chat completion protocol is stateless. The host supplies fresh messages per role.
  if (chat) readers.normal ??= chat
  if (jev) readers.jev ??= jev
  return { chat, review, readers }
}
