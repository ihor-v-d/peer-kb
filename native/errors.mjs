export class Fail extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
