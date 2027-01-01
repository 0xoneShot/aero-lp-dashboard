// Offline pre-push check for the repository's current workflow layout.
// Review new workflows and trigger forms explicitly. No Actions or Git calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const dir = new URL('../../.github/workflows/', import.meta.url)
const dispatch = '  workflow_dispatch:'

// As in workflows.test.mjs, check the checked-in text. Keep event names and
// the entire push filter, ignoring only schedule and dispatch parameters.
function triggers(text) {
  const lines = text.split(/\r?\n/).map((s) => s.trimEnd()).filter((s) => s && !s.trimStart().startsWith('#'))
  const headers = lines.filter((s) => /^(?:on|'on'|"on")\s*:/.test(s))
  assert.deepEqual(headers, ['on:'])
  const events = []
  let event
  for (const line of lines.slice(lines.indexOf('on:') + 1)) {
    if (!line.startsWith(' ')) break
    if (!line.startsWith('    ')) event = line
    else if (event === '  schedule:' || event === dispatch) continue
    events.push(line)
  }
  return events
}

test('only main can trigger refresh by push, quick and tick require dispatch', () => {
  const expected = {
    'paired-9127490-52999682802-joint.yml': ['  push:', '    branches: [dev-paired-9127490-52999682802-joint]'],
    'quick.yml': [dispatch],
    'refresh.yml': ['  schedule:', '  push:', '    branches: [main]', dispatch],
    'tick.yml': [dispatch],
  }
  const files = fs.readdirSync(dir).filter((name) => /\.ya?ml$/i.test(name)).sort()
  assert.deepEqual(files, Object.keys(expected), 'review every workflow before pushing')
  for (const name of files) {
    const text = fs.readFileSync(new URL(name, dir), 'utf8')
    assert.deepEqual(triggers(text), expected[name], name)
  }
})
