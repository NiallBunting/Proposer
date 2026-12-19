import React from 'react'
import { activeModels } from '../src/models.js'
import { toolCatalog } from '../src/tool-catalog.js'

export default function ToolCatalog({ app }) {
  const tools = toolCatalog({
    options: app.options,
    projects: app.projects.map((p) => p.id),
    connections: app.proposerOutputs,
    extras: app.extraFiles,
    bash: app.bashAvailable,
    jev: !!activeModels(app.connections).readers.jev
  })
  return (
    <div className="toolCatalog">
      <p>
        Proposer, PA chat, scheduled runs, follow-ups and Dreamer share this catalog. Reader questions need a
        current input or a search match. Each turn records the exact tools offered.
      </p>
      {tools.map(({ fn, label, status }) => (
        <details className="promptBlock" key={fn.name}>
          <summary>
            <strong>{label}</strong> <span className="tag">{status}</span>
          </summary>
          <p>{fn.description}</p>
          <pre className="promptView">{JSON.stringify(fn.parameters, null, 2)}</pre>
        </details>
      ))}
    </div>
  )
}
