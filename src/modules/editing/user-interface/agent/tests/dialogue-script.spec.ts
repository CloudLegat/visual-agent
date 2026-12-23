import { describe, expect, it } from 'vitest'

import { ImageCodecAdapter } from '@/modules/editing/infrastructure/agent/image-codec.adapter'

import { parseScriptedTurn, ScriptJudge } from '../dialogue-script'

const codec = new ImageCodecAdapter()

function png(paint: (pixel: number) => number): Buffer {
  const data = new Uint8Array(64 * 64 * 4)
  for (let pixel = 0; pixel < 64 * 64; pixel++) {
    data.fill(paint(pixel), pixel * 4, pixel * 4 + 3)
    data[pixel * 4 + 3] = 255
  }

  return codec.encodePng({ data, height: 64, width: 64 }, { gray: false })
}

const original = png(() => 100)
const edited = png((pixel) => pixel < 1024 ? 220 : 100)

describe('ScriptJudge', () => {
  it('rejects a refusal or an unchanged image where an edit was expected', () => {
    const judge = new ScriptJudge(original)
    expect(judge.judge(parseScriptedTurn('edited: убери кота'), { image: null, kind: 'refused', locks: [], text: '⚠️ Не получилось.' })).not.toEqual([])
    expect(judge.judge(parseScriptedTurn('edited: убери кота'), { image: original, kind: 'applied', locks: [], text: '✅ Готово.' })).toContain('edit is not a meaningful change (0.0000)')
  })

  it('rejects a refusal posing as an answer and an undo that does not restore the previous image', () => {
    const judge = new ScriptJudge(original)
    expect(judge.judge(parseScriptedTurn('answered: что на фото?'), { image: null, kind: 'refused', locks: [], text: '⚠️ Не понял.' })).not.toEqual([])
    expect(judge.judge(parseScriptedTurn('edited: убери кота'), { image: edited, kind: 'applied', locks: [], text: '✅ Готово.' })).toEqual([])
    expect(judge.judge(parseScriptedTurn('undone: отмени'), { image: edited, kind: 'undone', locks: [], text: '↩️ Вернул.' })).toEqual(['undo did not return the previous image'])
  })

  it('fails closed on undecodable images but accepts a valid generation with a new shape', () => {
    const corrupt = Buffer.concat([edited.subarray(0, 40), Buffer.alloc(200, 7)])
    expect(new ScriptJudge(original).judge(parseScriptedTurn('generated: нарисуй луну'), { image: corrupt, kind: 'applied', locks: [], text: '✅ Готово.' }))
      .toEqual(['generated image cannot be decoded'])
    expect(new ScriptJudge(corrupt).judge(parseScriptedTurn('generated: нарисуй луну'), { image: edited, kind: 'applied', locks: [], text: '✅ Готово.' }))
      .toEqual(['generated image cannot be decoded'])
    expect(new ScriptJudge(original).judge(parseScriptedTurn('edited: убери кота'), { image: corrupt, kind: 'applied', locks: [], text: '✅ Готово.' }))
      .toEqual(['edited image cannot be decoded'])
    const square = codec.encodePng({ data: new Uint8Array(32 * 64 * 4).fill(255), height: 32, width: 64 }, { gray: false })
    expect(new ScriptJudge(original).judge(parseScriptedTurn('generated: нарисуй луну'), { image: square, kind: 'applied', locks: [], text: '✅ Готово.' })).toEqual([])
  })

  it('requires an explicit expectation for every scripted message', () => {
    expect(() => parseScriptedTurn('убери кота')).toThrow('Expected')
  })
})
