export interface ParityLife {
  listen(target: EventTarget, type: string, listener: () => void): void;
  later(callback: () => void, ms: number): unknown;
  fetch(url: string): Promise<Response>;
}

export declare function drawParity(life: ParityLife): void;
