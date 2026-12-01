import { expect, it } from 'vitest'
import ts from 'typescript'
import path from 'node:path'

it('publishes useful native method, argument and return types through the SDK platform helper', () => {
  const program = ts.createProgram([path.resolve('test/types/nativeInternal.ts')], {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, skipLibCheck: true, noEmit: true, esModuleInterop: true, resolveJsonModule: true,
  })
  const errors = ts.getPreEmitDiagnostics(program)
  expect(errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
}, 15000)
