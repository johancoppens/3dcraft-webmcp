// Drives the page in headless Chrome as a browser agent would: reads the
// tools the page registered and models a small part through them.
//
//   node test/drive.mjs [--chrome <binary>] [--shot <file.png>] [--keep]
//
// Without --chrome it takes the newest Chrome under .chrome/ (npm run chrome),
// else google-chrome.
//
// Calls the tools through document.modelContext.executeTool where the browser
// has WebMCP, and through window.craft3d.tools where it has none (and says
// which). Exits 0 when every check passed.
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
// The project's own Chrome when it has one (npm run chrome), else the system's.
const ownChrome = async () => {
  const builds = await readdir(join(root, '.chrome/chrome')).catch(() => []);
  const newest = builds.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  return newest && join(root, '.chrome/chrome', newest, 'chrome-linux64/chrome');
};
const chrome = option('--chrome') ?? (await ownChrome()) ?? 'google-chrome';
const shot = option('--shot');
// A port nothing listens on, so a server of the person's own is never taken for ours.
const freePort = () =>
  new Promise((found, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => found(port));
    });
  });
const sitePort = await freePort();

const started = [];
const start = (command, args) => {
  const child = spawn(command, args, { stdio: 'ignore' });
  started.push(child);
  return child;
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const profile = await mkdtemp(join(tmpdir(), 'craft3d-webmcp-'));
let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
};

try {
  start('node', [join(root, 'scripts/serve.mjs'), String(sitePort)]);
  start(chrome, [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    // The flag chrome://flags/#enable-webmcp-testing, by its feature names.
    '--enable-features=WebMCPTesting,WebMCP',
    // A GPU by software, so it runs on a machine without one.
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--window-size=1280,800',
    'about:blank',
  ]);

  // The page's debugging socket.
  let target;
  for (let tries = 0; tries < 50 && !target; tries += 1) {
    await sleep(200);
    // Chrome writes the port it chose into its profile.
    const debugPort = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
    if (!debugPort) continue;
    const list = await fetch(`http://127.0.0.1:${debugPort}/json`).then((r) => r.json()).catch(() => []);
    target = list.find((entry) => entry.type === 'page');
  }
  if (!target) throw new Error(`no page in ${chrome} (is it installed?)`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((open, fail) => {
    socket.onopen = open;
    socket.onerror = () => fail(new Error('the debugging socket did not open'));
  });
  const waiting = new Map();
  const logged = [];
  let next = 1;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.consoleAPICalled') {
      logged.push(`${message.params.type}: ${message.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (message.method === 'Runtime.exceptionThrown') {
      logged.push(`exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`);
    }
    const answer = waiting.get(message.id);
    if (answer) {
      waiting.delete(message.id);
      answer(message);
    }
  };
  const send = (method, params = {}) =>
    new Promise((done) => {
      const id = next++;
      waiting.set(id, done);
      socket.send(JSON.stringify({ id, method, params }));
    });
  // Runs an async function's source in the page and returns what it resolves to.
  const inPage = async (source, ...args) => {
    const { result, error } = await send('Runtime.evaluate', {
      expression: `(${source})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (error) throw new Error(error.message);
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  const version = await send('Browser.getVersion');
  console.log(`browser: ${version.result.product}`);
  await send('Page.navigate', { url: `http://localhost:${sitePort}/` });

  // The page, once its tools are registered and 3DCraft runs.
  let state;
  for (let tries = 0; tries < 300; tries += 1) {
    await sleep(200);
    state = await inPage(async () => {
      if (!window.craft3d) return null;
      const registered = await window.craft3d.registered;
      const engine = await Promise.race([
        window.craft3d.engine.then(
          ({ ready }) => ({ ready }),
          (error) => ({ failed: error.message }),
        ),
        new Promise((later) => setTimeout(() => later(null), 100)),
      ]);
      return engine && { registered, engine };
    }).catch(() => null);
    if (state) break;
  }
  if (!state) {
    const says = await inPage(async () => `${location.href}\n${document.body?.innerText ?? ''}`).catch((error) => error.message);
    throw new Error(`the page did not start\n${says}\n${logged.join('\n')}`);
  }
  check('3DCraft runs', Boolean(state.engine.ready), state.engine.failed ?? `version ${state.engine.ready.version}`);
  if (!state.engine.ready) throw new Error('3DCraft did not start');

  const native = Boolean(state.registered.api);
  console.log(native ? `tools registered on ${state.registered.api}` : 'this browser has no WebMCP: calling window.craft3d.tools');

  // What an agent sees of the tools.
  if (native) {
    const seen = await inPage(async () => {
      const context = document.modelContext ?? navigator.modelContext;
      const tools = await context.getTools();
      window.waits = typeof context.waitForToolsUntil === 'function';
      return tools.map((tool) => ({
        name: tool.name,
        description: tool.description.length,
        schema: typeof tool.inputSchema,
      }));
    });
    check('the browser lists six tools', seen.length === 6, seen.map((tool) => tool.name).join(', '));
    console.log(`waitForToolsUntil: ${(await inPage(async () => window.waits)) ? 'called by the page' : 'not in this browser'}`);
    const long = seen.filter((tool) => tool.description > 500);
    check('descriptions within 500 characters', long.length === 0, long.map((tool) => `${tool.name} ${tool.description}`).join(', '));
  }

  // One tool call, as text in and text out.
  const callTool = async (name, input = {}) => {
    const text = await inPage(
      async (name, input, native) => {
        if (!native) return window.craft3d.tools[name](input);
        const context = document.modelContext ?? navigator.modelContext;
        const tool = (await context.getTools()).find((entry) => entry.name === name);
        try {
          return await context.executeTool(tool, input);
        } catch (error) {
          // Before Chrome 155.0.8052 the arguments were JSON text.
          if (!(error instanceof TypeError) && !/parse input arguments/.test(error.message)) throw error;
          return context.executeTool(tool, JSON.stringify(input));
        }
      },
      name,
      input,
      native,
    );
    const reply = typeof text === 'string' ? JSON.parse(text) : text;
    return { reply, size: typeof text === 'string' ? text.length : JSON.stringify(text).length };
  };
  const run = (id, params, intent) => callTool('command_run', { id, params, intent });

  let step = await callTool('doc_inspect');
  check('doc_inspect with nothing open', step.reply.ok && step.reply.result.document === null, JSON.stringify(step.reply).slice(0, 120));

  // What a client may cut a result at (Google's example agent: 8000 characters).
  const fits = (size) => size <= 8000;
  step = await callTool('command_list');
  const families = step.reply.result?.families ?? {};
  check('command_list: the ids by family', step.reply.ok && /\bextrude\b/.test(families.feature ?? '') && fits(step.size), `${step.reply.result?.count} commands in ${Object.keys(families).length} families, ${step.size} characters`);

  step = await callTool('command_list', { filter: 'sketch' });
  let listed = step.reply.result?.commands ?? [];
  check('command_list of a family has params', step.reply.ok && listed.some((command) => command.id === 'sketch.rect' && command.params) && fits(step.size), `${listed.length} commands, ${step.size} characters`);

  step = await callTool('command_list', { filter: 'feature' });
  listed = step.reply.result?.commands ?? [];
  check('command_list of a large family still fits', step.reply.ok && listed.length > 30 && fits(step.size) && Boolean(step.reply.result.leftOut), `${listed.length} commands, ${step.size} characters, left out: ${step.reply.result?.leftOut}`);

  step = await callTool('command_list', { id: 'feature.block' });
  check('command_list of one command', step.reply.ok && fits(step.size), `${step.size} characters`);

  step = await callTool('command_list', { brief: true });
  check('command_list takes the native server\'s brief', step.reply.ok && Boolean(step.reply.result.families), step.reply.error);

  step = await run('file.new', { units: 'mm' }, 'a new part in millimetres');
  check('file.new', step.reply.ok, step.reply.error);

  step = await run('feature.block', { size: ['40 mm', '20 mm', '10 mm'] }, 'the base block');
  check('feature.block', step.reply.ok, step.reply.error);

  step = await run('document.measure');
  check('the block measures 8000 mm³', step.reply.ok && Math.abs(step.reply.result.volume - 8000) < 1e-6, JSON.stringify(step.reply.result ?? step.reply.error).slice(0, 160));

  step = await run('feature.blok');
  check('an unknown command is a sentence to act on', !step.reply.ok && /feature\.block/.test(step.reply.error), step.reply.error);

  step = await callTool('command_run', { id: 'file.new', bogus: 1 });
  check('an unknown argument is refused', !step.reply.ok && /bogus/.test(step.reply.error), step.reply.error);

  step = await callTool('command_batch', {
    intent: 'a variable, then read it back',
    steps: [{ id: 'variable.set', params: { name: 'width', expr: '40 mm' } }, { id: 'document.measure' }],
  });
  check('command_batch', step.reply.ok && step.reply.result.completed === 2, JSON.stringify(step.reply).slice(0, 200));

  step = await callTool('command_batch', { steps: [{ id: 'nothing.here' }, { id: 'document.measure' }] });
  check('command_batch stops at a failed step', !step.reply.ok && step.reply.result?.completed === 1 && step.reply.result?.failed === 1, step.reply.error);

  // A sketch whose outline is drawn twice is no profile: the extrude is added and fails.
  step = await callTool('command_batch', {
    intent: 'a sketch that cannot be extruded',
    steps: [
      { id: 'sketch.create', params: { plane: 'xy', name: 'twice' } },
      { id: 'sketch.rect', params: { sketch: 'twice', from: [100, 0], to: [120, 10] } },
      { id: 'sketch.rect', params: { sketch: 'twice', from: [100, 0], to: [120, 10] } },
    ],
  });
  check('a sketch drawn twice', step.reply.ok, step.reply.error);
  step = await run('feature.extrude', { sketch: 'twice', distance: '5 mm', name: 'broken' });
  check('a feature that does not build is a warning', step.reply.ok && /`broken` was added but does not build/.test(step.reply.warnings?.[0] ?? ''), JSON.stringify(step.reply).slice(0, 260));
  step = await callTool('command_batch', { steps: [{ id: 'edit.undo' }, { id: 'edit.undo' }, { id: 'edit.undo' }, { id: 'edit.undo' }] });
  check('undone again', step.reply.ok && step.reply.result.completed === 4, step.reply.error);

  step = await callTool('doc_inspect');
  check('doc_inspect', step.reply.ok && step.reply.result.ok === true, `${step.size} characters`);

  step = await callTool('selection_get');
  check('selection_get', step.reply.ok, JSON.stringify(step.reply.result).slice(0, 120));

  step = await callTool('doc_render_preview', { view: 'iso', max_side: 512 });
  const pictured = await inPage(async () => {
    const picture = document.querySelector('#preview img');
    if (!picture) return null;
    await picture.decode();
    return { width: picture.naturalWidth, height: picture.naturalHeight };
  });
  check('doc_render_preview shows a picture', step.reply.ok && pictured?.width === 512 && pictured?.height === 384, `${JSON.stringify(step.reply).slice(0, 200)} ${JSON.stringify(pictured)}`);

  step = await run('file.export', { path: 'block.stl' }, 'an STL for the printer');
  const offered = await inPage(async () => [...document.querySelectorAll('#files a')].map((link) => link.download));
  check('file.export offers the file in the page', step.reply.ok && step.reply.result.files?.[0]?.name === 'block.stl' && offered.includes('block.stl'), JSON.stringify(step.reply).slice(0, 200));

  const shown = await inPage(async () => document.querySelectorAll('#calls li').length);
  check('the page shows the calls', shown >= 18, `${shown} entries`);

  if (shot) {
    await sleep(1500);
    const picture = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(shot, Buffer.from(picture.result.data, 'base64'));
    console.log(`screenshot: ${shot}`);
  }
  const trouble = logged.filter((line) => /^(error|exception)/.test(line));
  check('no errors in the console', trouble.length === 0, trouble.slice(0, 5).join(' | '));
  socket.close();
} catch (error) {
  failures += 1;
  console.error(`FAIL ${error.message}`);
} finally {
  for (const child of started) child.kill();
  if (!process.argv.includes('--keep')) await rm(profile, { recursive: true, force: true }).catch(() => {});
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
