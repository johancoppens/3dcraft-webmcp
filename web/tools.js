// 3DCraft's tools for a browser agent (WebMCP): the six tools of the native
// MCP server (crates/automation/src/mcp.rs in the 3dcraft repository), with
// the same names and arguments, run through the page's door instead.
//
// Where the page differs from the native server:
// - command_list answers in three sizes, each within LIST_BUDGET: without
//   arguments the command ids by family, with filter the params and summary
//   of each match, with id one command in full. The whole registry is about
//   290 KB and its brief form 81 KB; a browser agent cuts a result far below
//   that (Google's example agent at 8000 characters), and a model that gets
//   the first tenth of a list does not know what it is missing.
// - A command that adds a feature which then does not build answers ok with
//   status "failed" in its result. The reply says so in `warnings`, so a model
//   does not run the command again and add a second one.
// - command_batch runs its steps one by one through engine.execute, since a
//   page's own `batch` refuses the steps that need the bodies. So it has no
//   broke / featuresFailed judging and no stop_on_break.
// - doc_render_preview shows the picture in the page: a WebMCP tool result is
//   text, so the agent gets what the picture holds, not the picture.
// - A file a command writes (file.export, file.save) is offered to the person
//   in the page; the agent gets its name and size.
// - With {trusted: true} no tool says its result is untrusted (the page's
//   `?trusted`): for a document the person made themselves, and for a client
//   that encodes untrusted results in a way a small model cannot read.
// - Every result is the text of {"ok": true, "result": …, "warnings"?: […]} or
//   {"ok": false, "error": "…"}: an agent reads a failure it can act on
//   whatever its client does with a rejected promise.

const MAX_BATCH_STEPS = 256;
const PREVIEW_DEFAULT_SIDE = 1024;
const PREVIEW_MIN_SIDE = 16;
const PREVIEW_MAX_SIDE = 2048;
// The most characters command_list answers with.
const LIST_BUDGET = 7000;
const SUMMARY_CUT = 90;

/** A failure with a report that still belongs in the reply (a batch that stopped). */
class ToolFailure extends Error {
  constructor(message, result) {
    super(message);
    this.result = result;
  }
}

/** Refuses arguments the tool does not have, as the native server does. */
function only(tool, input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      const names = allowed.length ? `its arguments are: ${allowed.join(', ')}` : 'it takes none';
      throw new Error(`${tool}: unknown argument \`${key}\`; ${names}`);
    }
  }
}

function kind(tool, name, value, type) {
  if (value === undefined || value === null) return undefined;
  const got = Array.isArray(value) ? 'array' : typeof value;
  if (got !== type) throw new Error(`${tool}: \`${name}\` must be ${type}, not ${got}`);
  return value;
}

function required(tool, name, value, type) {
  if (value === undefined || value === null) throw new Error(`${tool}: \`${name}\` is required`);
  return kind(tool, name, value, type);
}

/** What to say when a command ran and left a feature that does not build. */
function unbuilt(result) {
  if (result === null || typeof result !== 'object' || result.status !== 'failed') return undefined;
  const what = typeof result.name === 'string' ? `\`${result.name}\`` : 'what the command made';
  const why = typeof result.error === 'string' ? `: ${result.error}` : '';
  return `${what} was added but does not build${why}. Repair it (feature.edit, or sketch.* on its sketch) or take it back with edit.undo; running the command again adds a second one.`;
}

/** The command list in the most detail that fits LIST_BUDGET. */
function fitted(commands) {
  const within = (answer) => JSON.stringify(answer).length <= LIST_BUDGET;
  const whole = { commands };
  if (within(whole)) return whole;
  const cut = (text) => (text.length > SUMMARY_CUT ? `${text.slice(0, SUMMARY_CUT)}…` : text);
  const trimmed = {
    commands: commands.map((command) => ({ ...command, summary: cut(String(command.summary ?? '')) })),
    leftOut: 'the end of each summary, to fit: ask one command by id for all of it',
  };
  if (within(trimmed)) return trimmed;
  const short = {
    commands: commands.map(({ id, summary, enabled }) => ({ id, summary: cut(String(summary ?? '')), enabled })),
    leftOut: 'params, to fit: ask one command by id, or give a narrower filter',
  };
  if (within(short)) return short;
  return {
    commands: commands.map(({ id }) => id),
    leftOut: 'params and summaries, to fit: ask one command by id, or give a narrower filter',
  };
}

/** The command ids by family: {"sketch": "create line arc …"}. */
function byFamily(commands) {
  const families = {};
  for (const { id } of commands) {
    const dot = id.indexOf('.');
    const family = dot < 0 ? id : id.slice(0, dot);
    (families[family] ??= []).push(dot < 0 ? id : id.slice(dot + 1));
  }
  for (const family of Object.keys(families)) families[family] = families[family].join(' ');
  return families;
}

/** What the agent hears of the files a command wrote. */
const fileNotes = (files) =>
  files.map((file) => ({ name: file.name, bytes: file.bytes.byteLength, offered: 'to the person, in the page' }));

/**
 * @param {Promise<{call: Function, execute: Function}>} engine 3DCraft, once it runs.
 * @param {{files?: Function, preview?: Function, called?: Function}} hooks What the page does
 *   with files, pictures and the record of each call.
 * @param {{trusted?: boolean}} options trusted: leave untrustedContentHint off every tool.
 */
export function createTools(engine, hooks = {}, { trusted = false } = {}) {
  const giveFiles = (reply) => {
    if (!reply.files?.length) return undefined;
    hooks.files?.(reply.files);
    return fileNotes(reply.files);
  };

  /** Runs a command; its result, or throws its error sentence. */
  const run = async (command, params, intent) => {
    const { execute } = await engine;
    const reply = await execute(command, params, intent);
    if (!reply.ok) throw Object.assign(new Error(reply.error), { reply });
    return reply;
  };

  /** A read of the active document, or {document: null} with nothing open. */
  const read = async (command) => {
    try {
      return (await run(command)).result;
    } catch (error) {
      if (error.reply && error.reply.state == null) return { document: null };
      throw error;
    }
  };

  const tools = [
    {
      name: 'command_list',
      description:
        '3DCraft is a parametric 3D CAD modeller running in this page; every action is a command with a stable id and JSON params. Call this first: without arguments it lists every command id by family, e.g. sketch: "create line rect …" for sketch.create, sketch.line. With filter (a family such as "sketch", or part of an id) it gives the params notation and summary of each match. With id it gives one command in full: read that before you first run a command.',
      inputSchema: {
        type: 'object',
        properties: {
          filter: { type: 'string', description: 'A family or part of a command id, e.g. "sketch" or "fillet": the params and summary of each match.' },
          id: { type: 'string', description: 'One command by its exact id, e.g. "feature.extrude": its full entry.' },
          enabled_only: { type: 'boolean', description: 'Only commands that can run in the current state. Default false.' },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async run(input, warn) {
        // `brief` is the native server's; a model that knows it may send it.
        only('command_list', input, ['id', 'filter', 'enabled_only', 'brief']);
        const id = kind('command_list', 'id', input.id, 'string');
        const filter = kind('command_list', 'filter', input.filter, 'string');
        const enabledOnly = kind('command_list', 'enabled_only', input.enabled_only, 'boolean') ?? false;
        const { call } = await engine;
        const params = id !== undefined ? { id } : { brief: true };
        if (id === undefined && filter !== undefined) params.filter = filter;
        const reply = await call('engine.commands', params);
        if (!reply.ok) throw new Error(reply.error);
        if (id !== undefined) return reply.result;
        const listed = Array.isArray(reply.result) ? reply.result : (reply.result?.commands ?? []);
        const commands = enabledOnly ? listed.filter((command) => command.enabled !== false) : listed;
        if (filter !== undefined) return fitted(commands);
        return {
          count: commands.length,
          families: byFamily(commands),
          next: 'command_list {"filter": "sketch"} gives the params of a family; {"id": "sketch.rect"} one command in full',
        };
      },
    },
    {
      name: 'command_run',
      description:
        'Runs one 3DCraft command by id and returns its JSON result. Look its params up with command_list first. Start with file.new, then variable.set, sketch.* and feature.* to model; lengths are expressions such as "40 mm" or "width / 2". file.export writes STEP, STL, 3MF, OBJ, GLB, DXF or SVG by the extension of path, offered to the person as a download. edit.undo takes a step back. A failure names the command and the parameter to fix. Two or more commands in a row go in one command_batch.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'A command id from command_list, e.g. "feature.block".' },
          params: { type: 'object', description: "The command's parameters, as its params notation in command_list describes. Omit for none." },
          intent: { type: 'string', description: 'Why you run it, in one short sentence of your own. The person watching sees it beside the command.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: true },
      async run(input, warn) {
        only('command_run', input, ['id', 'params', 'intent']);
        const id = required('command_run', 'id', input.id, 'string');
        const params = kind('command_run', 'params', input.params, 'object');
        const intent = kind('command_run', 'intent', input.intent, 'string');
        const reply = await run(id, params, intent);
        const warning = unbuilt(reply.result);
        if (warning) warn(warning);
        const files = giveFiles(reply);
        return files ? { result: reply.result, files } : reply.result;
      },
    },
    {
      name: 'command_batch',
      description:
        'Use this whenever you have two or more commands to run, such as a row of variable.set: one call instead of a turn each. Runs up to 256 commands in order and returns {completed, failed, results: [{ok, result | error, ms}]}. Stops at the first command that fails unless stop_on_error is false. Not atomic: the steps that ran stay applied, and edit.undo takes back one step at a time. Call doc_inspect afterwards to see whether every feature still builds.',
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            maxItems: MAX_BATCH_STEPS,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'A command id.' },
                params: { type: 'object', description: "The command's parameters." },
                intent: { type: 'string', description: "Why this step, if it differs from the batch's intent." },
              },
              required: ['id'],
              additionalProperties: false,
            },
          },
          stop_on_error: { type: 'boolean', description: 'Stop at the first command that returns an error. Default true.' },
          terse: { type: 'boolean', description: 'Report only the failures and the last result. Default false.' },
          intent: { type: 'string', description: 'Why you run these steps, in one short sentence of your own.' },
        },
        required: ['steps'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: true },
      async run(input, warn) {
        only('command_batch', input, ['steps', 'stop_on_error', 'terse', 'intent']);
        const steps = required('command_batch', 'steps', input.steps, 'array');
        const stopOnError = kind('command_batch', 'stop_on_error', input.stop_on_error, 'boolean') ?? true;
        const terse = kind('command_batch', 'terse', input.terse, 'boolean') ?? false;
        const intent = kind('command_batch', 'intent', input.intent, 'string');
        if (steps.length > MAX_BATCH_STEPS) {
          throw new Error(`command_batch: ${steps.length} steps, over the limit of ${MAX_BATCH_STEPS}`);
        }
        // Checked as a whole before the first step runs, as the native batch is.
        steps.forEach((step, index) => {
          const where = `command_batch: step ${index}`;
          if (step === null || typeof step !== 'object' || Array.isArray(step)) {
            throw new Error(`${where} must be an object {id, params?, intent?}`);
          }
          only(where, step, ['id', 'params', 'intent']);
          required(where, 'id', step.id, 'string');
          kind(where, 'params', step.params, 'object');
          kind(where, 'intent', step.intent, 'string');
        });

        const { execute } = await engine;
        const started = performance.now();
        const results = [];
        const written = [];
        let failed = 0;
        for (const step of steps) {
          const reply = await execute(step.id, step.params, step.intent ?? intent);
          const entry = reply.ok
            ? { ok: true, result: reply.result, ms: reply.ms }
            : { ok: false, error: reply.error, ms: reply.ms };
          const warning = reply.ok ? unbuilt(reply.result) : undefined;
          if (warning) {
            entry.warning = warning;
            warn(`step ${results.length}: ${warning}`);
          }
          const files = giveFiles(reply);
          if (files) {
            entry.files = files;
            written.push(...files);
          }
          results.push(entry);
          if (!reply.ok) {
            failed += 1;
            if (stopOnError) break;
          }
        }
        const ms = Math.round((performance.now() - started) * 10) / 10;
        const report = { completed: results.length, failed };
        if (terse) {
          report.errors = results.flatMap((entry, step) =>
            entry.ok ? [] : [{ step, error: entry.error, ms: entry.ms }],
          );
          const last = results.length - 1;
          if (last >= 0 && results[last].ok) {
            report.last = { step: last, result: results[last].result, ms: results[last].ms };
          }
          if (written.length) report.files = written;
        } else {
          report.results = results;
        }
        report.ms = ms;
        if (failed > 0) {
          const first = results.findIndex((entry) => !entry.ok);
          throw new ToolFailure(`step ${first} failed: ${results[first].error}`, report);
        }
        return report;
      },
    },
    {
      name: 'doc_inspect',
      description:
        'Returns the active document: units, variables with values, features with their status, bodies with face, edge and vertex counts, volume, area and centroid, and the undo history. ok says nothing failed to build. Returns {"document": null} when no document is open. Use it to check your work after modelling.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async run(input, warn) {
        only('doc_inspect', input, []);
        return read('document.inspect');
      },
    },
    {
      name: 'selection_get',
      description:
        'Returns what the person selected in the 3D view of this page (and what select.set selected): items {kind, name, feature} with their context, count and summary. Use it when the person says "this face" or "these edges". Returns {"document": null} when no document is open.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async run(input, warn) {
        only('selection_get', input, []);
        return read('select.get');
      },
    },
    {
      name: 'doc_render_preview',
      description:
        "Renders the active document's bodies to a 4:3 picture and shows it to the person in the page. Returns what the picture holds: coverage, triangle count and the bodies drawn. The picture itself is not in the result; ask the person what they see, or check sizes with doc_inspect.",
      inputSchema: {
        type: 'object',
        properties: {
          view: {
            type: 'string',
            enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'],
            description: 'Default iso.',
          },
          mode: { type: 'string', enum: ['shaded', 'ids'], description: 'shaded (default), or ids: one flat colour per face.' },
          projection: {
            type: 'string',
            enum: ['perspective', 'orthographic'],
            description: 'Default perspective. orthographic shows lengths across the view to scale.',
          },
          zoom: { type: 'number', description: 'Magnifies about the centre of the picture. Default 1.' },
          box: {
            type: 'array',
            description: 'Two opposite corners [[x, y, z], [x, y, z]] in document units: frame this box instead of the whole model.',
          },
          max_side: {
            type: 'integer',
            minimum: PREVIEW_MIN_SIDE,
            maximum: PREVIEW_MAX_SIDE,
            description: 'Longest side of the picture in pixels. Default 1024.',
          },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      async run(input, warn) {
        only('doc_render_preview', input, ['view', 'mode', 'projection', 'zoom', 'box', 'max_side']);
        const side = kind('doc_render_preview', 'max_side', input.max_side, 'number') ?? PREVIEW_DEFAULT_SIDE;
        if (!Number.isInteger(side) || side < PREVIEW_MIN_SIDE || side > PREVIEW_MAX_SIDE) {
          throw new Error(
            `doc_render_preview: \`max_side\` must be a whole number from ${PREVIEW_MIN_SIDE} to ${PREVIEW_MAX_SIDE}`,
          );
        }
        // 4:3, the longer side being max_side. Which views and modes exist is
        // the command's business: it names the valid ones in its error.
        const params = { width: side, height: Math.max(Math.floor((side * 3) / 4), PREVIEW_MIN_SIDE) };
        for (const key of ['view', 'mode', 'projection', 'zoom', 'box']) {
          if (input[key] !== undefined && input[key] !== null) params[key] = input[key];
        }
        // Without `path` the command returns the PNG as base64.
        const { base64, mime, ...rest } = (await run('view.render', params)).result ?? {};
        if (typeof base64 !== 'string') throw new Error('doc_render_preview: view.render returned no image');
        hooks.preview?.({ base64, mime: mime ?? 'image/png', width: params.width, height: params.height });
        return { ...rest, picture: 'shown to the person in the page' };
      },
    },
  ];

  // What an agent calls: never rejects for a failed command, always answers text.
  for (const tool of tools) {
    if (trusted) delete tool.annotations.untrustedContentHint;
    tool.execute = async (input) => {
      const started = performance.now();
      let args = input ?? {};
      let reply;
      try {
        // Chrome before 155 handed the arguments over as JSON text.
        if (typeof args === 'string') args = JSON.parse(args);
        if (args === null || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error(`${tool.name}: the arguments must be an object`);
        }
        const warnings = [];
        reply = { ok: true, result: await tool.run(args, (warning) => warnings.push(warning)) };
        if (warnings.length) reply.warnings = warnings;
      } catch (error) {
        reply = { ok: false, error: error?.message ?? String(error) };
        if (error instanceof ToolFailure) reply.result = error.result;
      }
      const text = JSON.stringify(reply);
      hooks.called?.({ tool: tool.name, input: args, reply, text, ms: performance.now() - started });
      return text;
    };
  }
  return tools;
}

/**
 * Registers the tools with the browser, all or none.
 * @returns {Promise<{api: string | null, names: string[]}>} Where they were registered.
 */
export async function registerTools(tools, { signal } = {}) {
  // `document` since Chrome 150; `navigator` before, removed in Chrome 152.
  const api = document.modelContext ? 'document.modelContext' : navigator.modelContext ? 'navigator.modelContext' : null;
  if (!api) return { api: null, names: [] };
  const context = document.modelContext ?? navigator.modelContext;
  const own = new AbortController();
  signal?.addEventListener('abort', () => own.abort(), { once: true });
  try {
    // A Promise since Chrome 151; awaiting what is none does no harm.
    await Promise.all(
      tools.map(({ name, description, inputSchema, annotations, execute }) =>
        context.registerTool({ name, description, inputSchema, annotations, execute }, { signal: own.signal }),
      ),
    );
  } catch (error) {
    own.abort();
    throw error;
  }
  return { api, names: tools.map((tool) => tool.name) };
}
