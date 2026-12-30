/** An expected failure. Its message never contains text taken from a value. */
export class EnvError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'EnvError';
  }
}
