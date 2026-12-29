import { Builder } from "./builder";
import type { ToWorker } from "./protocol";

const scope = self as unknown as { onmessage: (e: MessageEvent<ToWorker>) => void; postMessage: (message: unknown, transfer: Transferable[]) => void };
const builder = new Builder((message, transfer = []) => scope.postMessage(message, transfer));
scope.onmessage = ({ data }) => builder.take(data);
