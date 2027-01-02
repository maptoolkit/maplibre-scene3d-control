import { Builder } from "./builder";
import type { ToWorker } from "./protocol";

const scope = self as unknown as { onmessage: (e: MessageEvent<ToWorker>) => void; postMessage: (message: unknown, transfer: Transferable[]) => void };
// A message to itself comes after those of the map that are waiting, and sooner than a timer.
const { port1, port2 } = new MessageChannel();
let next: (() => void) | undefined;
port1.onmessage = () => next?.();
const builder = new Builder(
  (message, transfer = []) => scope.postMessage(message, transfer),
  (go) => {
    next = go;
    port2.postMessage(0);
  },
);
scope.onmessage = ({ data }) => builder.take(data);
