// Older workspaces could attach two regular models to different roles.
// Preserve those destinations until the owner pauses one.
export function activeModels(connections) {
  const enabled = connections.filter((c) => c.type === 'model' && c.enabled)
  const regular = enabled.filter((c) => (c.provider ?? 'regular') === 'regular')
  const jev = enabled.find((c) => c.provider === 'jev')
  const chat = regular.length === 1 ? regular[0] : regular.find((c) => c.chat)
  const review = jev ?? (regular.length === 1 ? regular[0] : regular.find((c) => c.propose))
  return { chat, review }
}
