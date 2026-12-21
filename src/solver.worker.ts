import { solve } from "./solver.ts";

export interface SolveRequest {
  id: number;
  n: number;
  stickers: Uint8Array;
}

export interface SolveReply {
  id: number;
  moves: Int32Array;
}

const scope = self as unknown as {
  onmessage: (e: MessageEvent<SolveRequest>) => void;
  postMessage(message: SolveReply, transfer: Transferable[]): void;
};

scope.onmessage = ({ data: { id, n, stickers } }) => {
  const moves = solve(stickers, n);
  scope.postMessage({ id, moves }, [moves.buffer]);
};
