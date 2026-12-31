const fail = () => { throw Error() }
// scripts/cache-crypt.mjs stores one authenticated, space-padded JSON
// object of file names to strings. Skip other entries without decoding them.
export function onlyError(data) {
  if (!data.length || data.length % (1024 * 1024) !== 0) fail()
  let i = 0, record
  function expect(byte) { if (data[i++] !== byte) fail() }
  expect(123)
  do {
    expect(34)
    const end = data.indexOf(34, i)
    if (end <= i || end - i > 255) fail()
    const name = data.toString('utf8', i, end)
    if (!/^[A-Za-z0-9_.-]+\.json$/.test(name)) fail()
    i = end + 1
    expect(58)
    const start = i
    expect(34)
    while (i < data.length && data[i] !== 34) {
      const b = data[i++]
      if (b < 32) fail()
      if (b === 92) {
        const escaped = data[i++]
        if (escaped === 117) {
          if (!/^[0-9a-f]{4}$/.test(data.toString('latin1', i, i + 4))) fail()
          i += 4
        } else if (![34, 92, 47, 98, 102, 110, 114, 116].includes(escaped)) fail()
      }
    }
    expect(34)
    if (name === 'last-error.json') {
      if (record !== undefined || i - start > 65536) fail()
      record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(start, i)))
    }
    if (data[i] !== 44) break
    i++
  } while (i < data.length)
  expect(125)
  while (i < data.length) expect(32)
  if (typeof record !== 'string') fail()
  return record
}
