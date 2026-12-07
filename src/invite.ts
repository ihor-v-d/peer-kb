import { Failure, type Request } from './args.js'

export function invitation(req: Request, input: string): Request {
  const value = input.trim()
  if (value.length > 96000) throw new Failure('BAD_INVITE', 'The invitation is too long.')
  const wrapped = /^peer-kb:\/\/join\/([a-f0-9]{64})#(qvac:\/\/(?:workspace|mesh)\/[a-z\d]+)$/i.exec(value)
  if (wrapped && req.command === 'join')
    return { ...req, project: wrapped[1].toLowerCase(), invite: wrapped[2] }
  if (!/^qvac:\/\/(workspace|device|mesh)\/[a-z\d]+$/i.test(value))
    throw new Failure('BAD_INVITE', 'Paste a complete vault invitation or a Workbench invitation.')
  return { ...req, invite: value }
}
