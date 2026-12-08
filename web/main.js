// The page: starts 3DCraft, registers its tools with the browser at once (a
// tool called before 3DCraft runs waits for it), and shows the person what an
// agent does: each call, the files it wrote and the last picture.
import { connect } from './bridge.js';
import { createTools, registerTools } from './tools.js';

const element = (id) => document.getElementById(id);
const say = (id, text, tone) => {
  element(id).textContent = text;
  element(id).className = tone;
};

// What a call was about, in a line: the command, the filter, the step count.
function subject({ tool, input }) {
  if (tool === 'command_run') return String(input.id ?? '');
  if (tool === 'command_batch') return `${Array.isArray(input.steps) ? input.steps.length : 0} steps`;
  if (tool === 'command_list') return String(input.id ?? input.filter ?? '');
  if (tool === 'doc_render_preview') return String(input.view ?? '');
  return '';
}

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`);

const hooks = {
  called(call) {
    const item = document.createElement('li');
    const details = item.appendChild(document.createElement('details'));
    const summary = details.appendChild(document.createElement('summary'));
    const mark = summary.appendChild(document.createElement('span'));
    mark.textContent = call.reply.ok ? '✓' : '✕';
    mark.className = call.reply.ok ? 'good' : 'bad';
    const what = summary.appendChild(document.createElement('span'));
    what.className = 'what';
    what.textContent = [call.tool, subject(call)].filter(Boolean).join(' · ');
    const cost = summary.appendChild(document.createElement('span'));
    cost.className = 'cost';
    cost.textContent = `${Math.round(call.ms)} ms · ${size(call.text.length)}`;
    const intent = typeof call.input.intent === 'string' ? call.input.intent : call.reply.ok ? '' : call.reply.error;
    if (intent) {
      const line = summary.appendChild(document.createElement('span'));
      line.className = 'intent';
      line.textContent = intent;
    }
    const body = details.appendChild(document.createElement('pre'));
    // Filled when opened: a long list costs nothing while it is closed.
    details.addEventListener(
      'toggle',
      () => {
        const shown = call.text.length > 20000 ? `${call.text.slice(0, 20000)}\n… (${size(call.text.length)} in all)` : call.text;
        body.textContent = `${JSON.stringify(call.input, null, 1)}\n\n${shown}`;
      },
      { once: true },
    );
    element('calls').prepend(item);
  },
  files(files) {
    for (const file of files) {
      const item = document.createElement('li');
      const link = item.appendChild(document.createElement('a'));
      link.href = URL.createObjectURL(new Blob([file.bytes]));
      link.download = file.name;
      link.textContent = file.name;
      item.appendChild(document.createElement('span')).textContent = ` · ${size(file.bytes.byteLength)}`;
      element('files').prepend(item);
    }
  },
  preview({ base64, mime }) {
    const picture = new Image();
    picture.alt = 'The picture the agent asked for';
    picture.src = `data:${mime};base64,${base64}`;
    element('preview').replaceChildren(picture);
  },
};

const engine = connect({ canvas: element('craft3d_canvas') });
// `?trusted`: the document is the person's own, so no result is marked untrusted.
const trusted = new URLSearchParams(location.search).has('trusted');
const tools = createTools(engine, hooks, { trusted });

// For the console, and for a driver where the browser has no WebMCP:
// craft3d.tools.command_run({id: 'file.new'}), (await craft3d.engine).execute(…).
window.craft3d = { engine, tools: Object.fromEntries(tools.map((tool) => [tool.name, tool.execute])) };

const registered = registerTools(tools).then(
  ({ api, names }) => {
    if (api) {
      say('tools', `${names.length} registered (${api})${trusted ? ', results trusted' : ''}`, 'good');
    } else {
      say('tools', 'this browser has no WebMCP', 'bad');
      element('hint').innerHTML =
        'In Chrome, enable <code>chrome://flags/#enable-webmcp-testing</code> and relaunch. ' +
        'Until then the tools answer in the console: <code>craft3d.tools</code>.';
    }
    return { api, names };
  },
  (error) => {
    say('tools', `not registered: ${error.message}`, 'bad');
    return { api: null, names: [], error: error.message };
  },
);
window.craft3dToolsReady?.resolve(registered);
window.craft3d.registered = registered;

engine.then(
  ({ ready }) => {
    element('loading').remove();
    say('engine', `${ready.version}, running`, 'good');
    for (const warning of ready.warnings ?? []) console.warn('3DCraft:', warning);
  },
  (error) => {
    element('loading').textContent = `3DCraft could not start: ${error.message}`;
    say('engine', 'not running', 'bad');
  },
);
