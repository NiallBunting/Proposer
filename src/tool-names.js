import { plugins } from './plugins.js'
export const internal = {
  rm: 'workspace.rm',
  write: 'workspace.write',
  edit: 'workspace.edit',
  add_task: 'projects.add_task',
  add_memory: 'memory.add',
  add_note: 'projects.add_note',
  complete_task: 'projects.complete_task',
  ask_user: 'notify.user',
  notify_user: 'notify.user',
  notify_draw: 'notify.draw',
  schedule: 'schedules.create'
}

export const outputs = {
  mail: ['email.send'],
  watcher: ['files.edit', 'files.create', 'folders.create'],
  ...Object.fromEntries(Object.entries(plugins).map(([type, p]) => [type, Object.keys(p.tools)])),
  model: []
}
