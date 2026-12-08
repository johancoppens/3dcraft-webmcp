// The page's end of 3DCraft's door (Embed, experimental): loads the web build
// that sits beside the page and talks to it over the MessagePort that
// craft3d_connect() gives. The protocol is the one of every 3DCraft transport:
// docs/control-protocol.md › "The page as a transport" in the 3dcraft repository.

/**
 * Starts 3DCraft in `canvas` and resolves once it said `ready`.
 * Rejects when the build is missing or 3DCraft could not start (`failed`).
 *
 * @param {{canvas: HTMLCanvasElement, manifest?: string, onEvent?: (event: object) => void}} options
 * @returns {Promise<{ready: object, call: Function, execute: Function}>}
 */
export async function connect({ canvas, manifest = './craft3d.json', onEvent = () => {} }) {
  const at = (path) => new URL(path, document.baseURI).href;
  const response = await fetch(at(manifest));
  if (!response.ok) {
    throw new Error('no 3DCraft web build beside the page (run scripts/fetch-3dcraft.sh)');
  }
  const names = await response.json();
  // The canvas names the worker, so the page needs nothing in its head.
  canvas.dataset.craft3dWorker = at(names.worker);

  const glue = await import(at(names.js));
  await glue.default({ module_or_path: at(names.wasm) });
  // One port for the page's lifetime: a second craft3d_connect() throws.
  const port = glue.craft3d_connect();

  const waiting = new Map();
  let next = 1;
  const ready = await new Promise((resolve, reject) => {
    port.onmessage = ({ data }) => {
      if (data?.event === 'ready') resolve(data);
      else if (data?.event === 'failed') reject(new Error(data.error));
      if (data?.event) {
        onEvent(data);
        return;
      }
      const answer = waiting.get(data?.id);
      if (answer) {
        waiting.delete(data.id);
        answer(data);
      }
    };
  });

  /** Sends one request; resolves with the whole reply ({ok, result | error, ms, state, files?}). */
  const call = (method, params = {}, bytes) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      port.postMessage(bytes ? { id, method, params, bytes } : { id, method, params });
    });

  /** Runs one command by id. Never rejects: a failed command is a reply with ok false. */
  const execute = (command, params, intent) => {
    const request = { command };
    if (params !== undefined) request.params = params;
    if (intent) request.intent = intent;
    return call('engine.execute', request);
  };

  return { ready, call, execute };
}
