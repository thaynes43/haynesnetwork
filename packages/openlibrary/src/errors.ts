// ADR-127 / DESIGN-056 D-01 — errors never include the person's query or an upstream body.
export class OpenLibraryError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}
export class OpenLibraryInputError extends OpenLibraryError {}
export class OpenLibraryHttpError extends OpenLibraryError {
  constructor(
    readonly status: number,
    readonly retryAfterSeconds = 1,
  ) {
    super(`Open Library returned HTTP ${status}`);
  }
}
export class OpenLibraryTimeoutError extends OpenLibraryError {
  constructor() {
    super('Open Library search timed out');
  }
}
export class OpenLibraryNetworkError extends OpenLibraryError {
  constructor() {
    super('Open Library search could not connect');
  }
}
export class OpenLibraryBodyError extends OpenLibraryError {
  constructor() {
    super('Open Library search returned an invalid response');
  }
}
